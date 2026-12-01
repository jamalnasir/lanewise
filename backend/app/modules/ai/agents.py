"""The agents. Each one finds situations with plain queries (the same for both engines), then
writes a suggestion with the company's engine:

- rules: templates and a fixed ranking. Free, instant, always available.
- llm: the configured model writes the text and, for dispatch, picks the driver from the
  candidates the rules found. Its answer is validated; anything off (an error, an invalid
  choice, the monthly limit) falls back to rules for that suggestion, and the note says why.

Agents only suggest. Nothing changes until a person approves (see service.approve).
"""

import json
import logging
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.crypto import unseal_json
from app.core.db import utcnow
from app.core.outbox import Actor, record_event, reset_actor, set_actor
from app.modules.ai import providers
from app.modules.ai.models import AgentSuggestion, AISettings, Engine, SuggestionStatus
from app.modules.ai.providers import LLMConfig, LLMError
from app.modules.crm.models import Customer
from app.modules.fleet import service as fleet
from app.modules.fleet.models import Driver, VehicleStatus
from app.modules.insights.api import collect_exceptions
from app.modules.shipments.models import Shipment
from app.modules.shipments.models import ShipmentStatus as S

log = logging.getLogger(__name__)
KEY_PURPOSE = "ai-provider-key"
MAX_LLM_CALLS_PER_RUN = 12
DISMISS_QUIET_HOURS = 24  # a dismissed suggestion isn't offered again for this long

AGENTS: dict[str, dict[str, str]] = {
    "dispatch": {
        "label": "Dispatch agent",
        "description": "Finds loads picking up in the next 24 hours with no driver and suggests "
        "the best available driver and truck.",
    },
    "customer": {
        "label": "Customer agent",
        "description": "Drafts an update email to the customer when a load runs 30+ minutes "
        "late or a delivery fails. You review the email before it's sent.",
    },
    "fleet": {
        "label": "Fleet agent",
        "description": "Watches service dates, mileage and driver documents; suggests taking a "
        "truck into the shop before service is overdue.",
    },
    "briefing": {
        "label": "Ops briefing",
        "description": "Writes a short briefing of what needs attention, from the exceptions list.",
    },
}


@dataclass
class Candidate:
    agent: str
    kind: str
    dedupe_key: str
    href: str
    ref: str
    title: str  # rules text
    body: str
    impact: str
    action: dict[str, Any] = field(default_factory=dict)
    facts: dict[str, Any] = field(default_factory=dict)  # what the model is told
    options: list[dict[str, Any]] = field(default_factory=list)  # dispatch: drivers to pick from


@dataclass
class RunResult:
    created: int = 0
    expired: int = 0
    llm_calls: int = 0
    fallbacks: int = 0
    errors: list[str] = field(default_factory=list)


# ---------------------------------------------------------------- settings helpers


async def get_settings_row(session: AsyncSession, tenant_id: uuid.UUID) -> AISettings:
    row = await session.scalar(select(AISettings).where(AISettings.tenant_id == tenant_id))
    if row is None:
        row = AISettings(
            tenant_id=tenant_id,
            engine=Engine.RULES,
            provider="anthropic",
            model=providers.DEFAULT_ANTHROPIC_MODEL,
            agents=default_agents(),
        )
        session.add(row)
        await session.flush()
    return row


def default_agents() -> dict[str, dict[str, Any]]:
    return {a: {"enabled": True, "engine": "default"} for a in AGENTS}


def agent_config(row: AISettings, agent: str) -> dict[str, Any]:
    return {**default_agents()[agent], **(row.agents or {}).get(agent, {})}


def llm_config(row: AISettings) -> LLMConfig:
    key = unseal_json(row.api_key_enc, KEY_PURPOSE)["key"] if row.api_key_enc else ""
    return LLMConfig(row.provider, row.model, key, row.base_url)


def llm_ready(row: AISettings) -> str:
    """'' when the LLM can be called, otherwise why not."""
    if not row.model:
        return "no model chosen"
    if row.provider == "openai_compatible":
        return "" if row.base_url else "no server URL"
    return "" if row.api_key_enc else "no API key saved"


def effective_engine(row: AISettings, agent: str) -> str:
    choice = agent_config(row, agent).get("engine", "default")
    return row.engine if choice == "default" else choice


def month_now() -> str:
    return utcnow().strftime("%Y-%m")


def record_usage(row: AISettings, reply: providers.LLMReply) -> None:
    if row.usage_month != month_now():
        row.usage_month, row.llm_calls, row.input_tokens, row.output_tokens = month_now(), 0, 0, 0
    row.llm_calls += 1
    row.input_tokens += reply.input_tokens
    row.output_tokens += reply.output_tokens


def calls_this_month(row: AISettings) -> int:
    return row.llm_calls if row.usage_month == month_now() else 0


# ---------------------------------------------------------------- finders


def _when(dt: datetime, now: datetime) -> str:
    minutes = int((dt - now).total_seconds() // 60)
    if minutes < 0:
        return f"{-minutes // 60} h {-minutes % 60} min ago" if minutes <= -60 else "just now"
    if minutes < 60:
        return f"in {minutes} min"
    return f"in {minutes // 60} h {minutes % 60:02d} min"


async def find_dispatch(session: AsyncSession, t: uuid.UUID, now: datetime) -> list[Candidate]:
    loads = list(
        await session.scalars(
            select(Shipment)
            .where(
                Shipment.tenant_id == t,
                Shipment.status == S.BOOKED,
                Shipment.driver_id.is_(None),
                Shipment.pickup_window_start <= now + timedelta(hours=24),
            )
            .order_by(Shipment.pickup_window_start)
        )
    )
    if not loads:
        return []
    drivers = await fleet.list_drivers(session, t)
    stats = await fleet.driver_stats(session, t, [d.id for d in drivers])
    vehicles = {v.id: v for v in await fleet.list_vehicles(session, t)}
    pool: list[Driver] = [
        d for d in drivers if fleet.driver_status(d, stats[d.id].current) == "available"
    ]
    customers = await _customer_names(session, t, {s.customer_id for s in loads})
    out = []
    for s in loads:
        if not pool:
            break

        def score(d: Driver, s: Shipment = s) -> tuple:
            local = bool(d.home_base) and d.home_base.lower() in s.origin_city.lower()
            truck = vehicles.get(d.vehicle_id) if d.vehicle_id else None
            ok_truck = truck is not None and truck.status == VehicleStatus.IN_SERVICE
            return (not local, not ok_truck, -(stats[d.id].on_time_rate or 0), d.name)

        ranked = sorted(pool, key=score)[:4]
        options = []
        for d in ranked:
            truck = vehicles.get(d.vehicle_id) if d.vehicle_id else None
            usable = truck if truck and truck.status == VehicleStatus.IN_SERVICE else None
            options.append(
                {
                    "driver_id": str(d.id),
                    "name": d.name,
                    "home_base": d.home_base,
                    "license": d.license_class,
                    "vehicle_id": str(usable.id) if usable else None,
                    "vehicle": fleet.vehicle_label(usable) if usable else "",
                    "on_time_30d": stats[d.id].on_time_rate,
                    "deliveries_30d": stats[d.id].deliveries_30d,
                }
            )
        best = options[0]
        who = customers.get(s.customer_id, "the customer")
        reasons = []
        if best["home_base"]:
            reasons.append(f"based in {best['home_base']}")
        if best["vehicle"]:
            reasons.append(f"drives {best['vehicle']}")
        if best["on_time_30d"] is not None:
            reasons.append(f"{round(best['on_time_30d'] * 100)}% on time over 30 days")
        out.append(
            Candidate(
                agent="dispatch",
                kind="assign_driver",
                dedupe_key=f"assign:{s.id}",
                href=f"/dispatch?selected={s.id}",
                ref=s.number,
                title=f"Assign {best['name']} to {s.number}",
                body=(
                    f"{s.number} for {who} picks up in {s.origin_city} "
                    f"{_when(s.pickup_window_start, now)} and has no driver. "
                    f"{best['name']} is available"
                    + (f" ({', '.join(reasons)})" if reasons else "")
                    + "."
                ),
                impact="Pickup covered",
                action={
                    "type": "assign_driver",
                    "shipment_id": str(s.id),
                    "driver_id": best["driver_id"],
                    "vehicle_id": best["vehicle_id"],
                },
                facts={
                    "shipment": s.number,
                    "customer": who,
                    "lane": f"{s.origin_city}, {s.origin_region} to "
                    f"{s.destination_city}, {s.destination_region}",
                    "pickup": _when(s.pickup_window_start, now),
                    "pallets": s.pallets,
                    "weight_lb": s.weight_lb,
                    "equipment": s.equipment,
                    "special_instructions": s.special_instructions[:300],
                },
                options=options,
            )
        )
        # One suggestion per driver per run.
        pool = [d for d in pool if str(d.id) != best["driver_id"]]
    return out


async def _customer_names(
    session: AsyncSession, t: uuid.UUID, ids: set[uuid.UUID]
) -> dict[uuid.UUID, str]:
    from app.modules.crm.queries import customer_names

    return await customer_names(session, t, ids)


async def find_customer(
    session: AsyncSession, t: uuid.UUID, now: datetime, company: str
) -> list[Candidate]:
    loads = list(
        await session.scalars(
            select(Shipment).where(
                Shipment.tenant_id == t,
                Shipment.status.in_((S.PICKED_UP, S.IN_TRANSIT, S.OUT_FOR_DELIVERY, S.FAILED)),
            )
        )
    )
    loads = [s for s in loads if s.status == S.FAILED or s.delay_minutes >= 30]
    if not loads:
        return []
    customers = {
        c.id: c
        for c in await session.scalars(
            select(Customer)
            .where(Customer.id.in_({s.customer_id for s in loads}))
            .options(selectinload(Customer.contacts))
        )
    }
    out = []
    for s in sorted(loads, key=lambda s: (s.status != S.FAILED, -s.delay_minutes)):
        c = customers.get(s.customer_id)
        if c is None:
            continue
        contact = next((x for x in c.contacts if x.is_primary and x.email), None) or next(
            (x for x in c.contacts if x.email), None
        )
        if contact is None:
            continue
        failed = s.status == S.FAILED
        first = contact.name.split(" ")[0] if contact.name else "there"
        ref = s.customer_reference or s.number
        if failed:
            subject = f"Delivery update for {ref}"
            text = (
                f"Hi {first},\n\nWe weren't able to complete today's delivery of {ref} to "
                f"{s.destination_name} in {s.destination_city}"
                + (f" ({s.status_note.lower()})" if s.status_note else "")
                + ". We're arranging a redelivery and will confirm the new time shortly.\n\n"
                f"Sorry for the inconvenience.\n\n{company} dispatch"
            )
            bucket = "failed"
        else:
            # No clock time: the server doesn't know the reader's time zone.
            subject = f"{ref} is running about {s.delay_minutes} minutes late"
            text = (
                f"Hi {first},\n\n{ref} to {s.destination_name} in {s.destination_city} is "
                f"running about {s.delay_minutes} minutes behind schedule"
                + (f" ({s.status_note.lower()})" if s.status_note else "")
                + ", so we now expect it about that much later than planned. We'll let you "
                f"know if anything changes.\n\nThanks for your patience.\n\n{company} dispatch"
            )
            bucket = f"late{s.delay_minutes // 60}"
        out.append(
            Candidate(
                agent="customer",
                kind="email_customer",
                dedupe_key=f"email:{s.id}:{bucket}",
                href=f"/shipments/{s.id}",
                ref=s.number,
                title=f"Email {contact.name} at {c.name} about {s.number}",
                body=text,
                impact="Failed delivery" if failed else f"{s.delay_minutes} min late",
                action={
                    "type": "email_customer",
                    "customer_id": str(c.id),
                    "contact_id": str(contact.id),
                    "to": contact.email,
                    "subject": subject,
                },
                facts={
                    "company": company,
                    "customer": c.name,
                    "contact_first_name": first,
                    "reference": ref,
                    "destination": f"{s.destination_name}, {s.destination_city}",
                    "situation": "failed delivery" if failed else "running late",
                    "delay_minutes": s.delay_minutes,
                    "reason": s.status_note,
                },
            )
        )
    return out


async def find_fleet(session: AsyncSession, t: uuid.UUID, now: datetime) -> list[Candidate]:
    today = now.date()
    out = []
    vehicles = await fleet.list_vehicles(session, t)
    vstats = await fleet.vehicle_stats(session, t, [v.id for v in vehicles])
    for v in vehicles:
        if v.status != VehicleStatus.IN_SERVICE:
            continue
        reasons = []
        if v.next_service_on is not None and (v.next_service_on - today).days <= 3:
            days = (v.next_service_on - today).days
            reasons.append(
                f"service overdue since {v.next_service_on.isoformat()}"
                if days < 0
                else f"service due {'today' if days == 0 else f'in {days} days'}"
            )
        if v.next_service_mi is not None and v.next_service_mi - v.odometer_mi <= 250:
            left = v.next_service_mi - v.odometer_mi
            reasons.append(
                "service mileage reached" if left <= 0 else f"{left:,} mi to service mileage"
            )
        if not reasons:
            continue
        current = vstats[v.id].current
        on_road = current is not None and current.status in fleet.MOVING
        out.append(
            Candidate(
                agent="fleet",
                kind="vehicle_in_shop",
                dedupe_key=f"service:{v.id}:{v.next_service_on}:{v.next_service_mi}",
                href=f"/vehicles/{v.id}",
                ref=v.code,
                title=f"Book {v.code} into the shop",
                body=(
                    f"{fleet.vehicle_label(v)}: {' and '.join(reasons)}. "
                    + (
                        f"It's on the road with {current.number}; take it in when that "
                        "load is delivered."
                        if on_road and current
                        else "Marking it in the shop keeps dispatch from assigning it."
                    )
                ),
                impact="Avoid a breakdown",
                action={"type": "vehicle_in_shop", "vehicle_id": str(v.id)},
                facts={
                    "vehicle": fleet.vehicle_label(v),
                    "make_model": f"{v.year or ''} {v.make} {v.model}".strip(),
                    "odometer_mi": v.odometer_mi,
                    "reasons": reasons,
                    "current_load": current.number if current else None,
                    "on_the_road": on_road,
                },
            )
        )
    for d in await fleet.list_drivers(session, t):
        for alert in fleet.driver_alerts(d, today):
            soon = "expired" in alert or any(f"in {n} day" in alert for n in range(0, 15))
            if not soon:
                continue
            out.append(
                Candidate(
                    agent="fleet",
                    kind="driver_document",
                    dedupe_key=f"driverdoc:{d.id}:{alert}",
                    href=f"/drivers/{d.id}",
                    ref=d.name,
                    title=f"{d.name}: {alert[0].lower() + alert[1:]}",
                    body=(
                        f"{d.name}'s {alert[0].lower() + alert[1:]}. Ask them for the renewed "
                        "document and upload it on their driver page."
                        + (" They can't be dispatched until then." if "expired" in alert else "")
                    ),
                    impact="Keep the driver dispatchable",
                    facts={"driver": d.name, "alert": alert},
                )
            )
    return out


async def find_briefing(session: AsyncSession, t: uuid.UUID, now: datetime) -> list[Candidate]:
    ex = await collect_exceptions(session, t)
    if not ex.items:
        return []
    c = ex.counts
    top = ex.items[:8]
    parts = [f"{n} {sev}" for sev, n in (("critical", c.critical), ("high", c.high)) if n]
    lines = [f"- {e.ref}: {e.title} ({e.severity})" for e in top[:5]]
    body = (
        f"{c.all} open exception{'s' if c.all != 1 else ''}"
        + (f", {' and '.join(parts)}" if parts else "")
        + (
            f". Loads are {ex.late_minutes_total} min late in total"
            if ex.late_minutes_total
            else ""
        )
        + (f", with ${ex.value_at_risk:,.0f} of freight at risk" if ex.value_at_risk else "")
        + ".\n\nStart with:\n"
        + "\n".join(lines)
    )
    signature = ",".join(sorted(e.id for e in ex.items))
    return [
        Candidate(
            agent="briefing",
            kind="briefing",
            dedupe_key=f"briefing:{uuid.uuid5(uuid.NAMESPACE_URL, signature)}",
            href="/exceptions",
            ref="",
            title="Operations briefing",
            body=body,
            impact=f"{c.all} exceptions",
            facts={
                "counts": c.model_dump(),
                "late_minutes_total": ex.late_minutes_total,
                "value_at_risk_usd": float(ex.value_at_risk),
                "top": [
                    {
                        "ref": e.ref,
                        "severity": e.severity,
                        "title": e.title,
                        "detail": e.detail,
                        "impact": e.impact,
                    }
                    for e in top
                ],
            },
        )
    ]


# ---------------------------------------------------------------- LLM writing

SYSTEM = (
    "You write short, practical suggestions for the operations team of {company}, a freight "
    "carrier using the Lanewise dispatch system. Use only the facts you are given: never "
    "invent names, times, numbers or causes. Plain, friendly, specific language; no "
    "markdown headings. Reply with one JSON object and nothing else."
)


def _prompt(c: Candidate) -> str:
    facts = json.dumps(c.facts, default=str, indent=1)
    if c.kind == "assign_driver":
        options = json.dumps(c.options, default=str, indent=1)
        return (
            f"A load has no driver.\nLoad:\n{facts}\n\nAvailable drivers (already filtered "
            f"for availability):\n{options}\n\nPick the best driver. Prefer drivers based near "
            "the pickup, with a truck, and with a better on-time record. Reply as "
            '{"driver_id": "<one of the driver_id values>", "title": "<= 80 chars, e.g. '
            'Assign Ana to SL-1001>", "body": "<1-2 sentences explaining why>"}'
        )
    if c.kind == "email_customer":
        return (
            f"Write an email to a customer contact about their shipment.\nFacts:\n{facts}\n\n"
            "Apologise briefly, say what happened and what happens next. Sign off as "
            f"{c.facts.get('company')} dispatch. Under 120 words. Reply as "
            '{"subject": "<= 90 chars", "body": "<the email, plain text with line breaks>"}'
        )
    if c.kind == "briefing":
        return (
            f"Write the shift briefing from these open exceptions:\n{facts}\n\n3 to 5 "
            "sentences: the overall picture first, then the two or three things to handle "
            'first and why. Reply as {"body": "<the briefing>"}'
        )
    return (
        f"Rewrite this fleet suggestion so a dispatcher understands it at a glance.\n"
        f"Facts:\n{facts}\n\nReply as "
        '{"title": "<= 80 chars", "body": "<1-2 sentences, say what to do>"}'
    )


def _apply_llm(c: Candidate, data: dict[str, Any]) -> None:
    """Validates the model's answer and copies it onto the candidate; raises LLMError."""

    def text(key: str, limit: int, required: bool = True) -> str | None:
        value = data.get(key)
        if value is None and not required:
            return None
        if not isinstance(value, str) or not value.strip():
            raise LLMError(f"The model's answer had no {key}")
        return value.strip()[:limit]

    if c.kind == "assign_driver":
        choice = next((o for o in c.options if o["driver_id"] == data.get("driver_id")), None)
        if choice is None:
            raise LLMError("The model picked a driver who isn't available")
        c.action = {
            **c.action,
            "driver_id": choice["driver_id"],
            "vehicle_id": choice["vehicle_id"],
        }
        c.title = text("title", 120) or c.title
        if choice["name"] not in c.title:
            c.title = f"Assign {choice['name']} to {c.ref}"
        c.body = text("body", 600) or c.body
    elif c.kind == "email_customer":
        c.action = {**c.action, "subject": text("subject", 150)}
        c.body = text("body", 4000) or c.body
    elif c.kind == "briefing":
        c.body = text("body", 1500) or c.body
    else:
        c.title = text("title", 120) or c.title
        c.body = text("body", 600) or c.body


# ---------------------------------------------------------------- run


FINDERS = ("dispatch", "customer", "fleet", "briefing")


async def _find(
    agent: str, session: AsyncSession, t: uuid.UUID, now: datetime, company: str
) -> list[Candidate]:
    if agent == "dispatch":
        return await find_dispatch(session, t, now)
    if agent == "customer":
        return await find_customer(session, t, now, company)
    if agent == "fleet":
        return await find_fleet(session, t, now)
    return await find_briefing(session, t, now)


async def run(
    session: AsyncSession, t: uuid.UUID, company: str, only: str | None = None
) -> RunResult:
    """Finds situations for every enabled agent, writes new suggestions, and expires open ones
    whose situation has gone away."""
    row = await get_settings_row(session, t)
    now = utcnow()
    result = RunResult()
    cfg: LLMConfig | None = None
    for agent in FINDERS:
        if only and agent != only:
            continue
        if not agent_config(row, agent).get("enabled", True):
            continue
        candidates = await _find(agent, session, t, now, company)
        keys = {c.dedupe_key for c in candidates}
        existing = list(
            await session.scalars(
                select(AgentSuggestion).where(
                    AgentSuggestion.tenant_id == t, AgentSuggestion.agent == agent
                )
            )
        )
        for s in existing:
            if s.status == SuggestionStatus.OPEN and s.dedupe_key not in keys:
                s.status = SuggestionStatus.EXPIRED
                s.resolved_at = now
                result.expired += 1
        quiet = now - timedelta(hours=DISMISS_QUIET_HOURS)
        seen = {
            s.dedupe_key
            for s in existing
            if s.status
            in (SuggestionStatus.OPEN, SuggestionStatus.APPROVED, SuggestionStatus.FAILED)
            or (s.status == SuggestionStatus.DISMISSED and (s.resolved_at or now) > quiet)
        }
        engine = effective_engine(row, agent)
        for c in candidates:
            if c.dedupe_key in seen:
                continue
            used, model, note = "rules", "", ""
            if engine == Engine.LLM:
                why_not = llm_ready(row)
                if not why_not and calls_this_month(row) >= row.monthly_call_limit:
                    why_not = f"monthly limit of {row.monthly_call_limit} LLM calls reached"
                if not why_not and result.llm_calls >= MAX_LLM_CALLS_PER_RUN:
                    why_not = "per-run LLM limit reached; the next run continues"
                if why_not:
                    used, note = "rules_fallback", f"Rules used: {why_not}"
                else:
                    cfg = cfg or llm_config(row)
                    try:
                        result.llm_calls += 1
                        reply = await providers.complete(
                            cfg, SYSTEM.format(company=company), _prompt(c)
                        )
                        record_usage(row, reply)
                        _apply_llm(c, providers.parse_json(reply.text))
                        used, model = "llm", row.model
                    except LLMError as exc:
                        used, note = "rules_fallback", f"Rules used: {exc.message}"
                        row.last_error = exc.message[:500]
                        result.errors.append(exc.message)
                if used == "rules_fallback":
                    result.fallbacks += 1
            suggestion = AgentSuggestion(
                tenant_id=t,
                agent=agent,
                kind=c.kind,
                dedupe_key=c.dedupe_key,
                title=c.title[:200],
                body=c.body,
                impact=c.impact[:120],
                action=c.action,
                engine=used,
                model=model,
                note=note[:500],
                href=c.href,
                ref=c.ref[:60],
            )
            session.add(suggestion)
            await session.flush()
            token = set_actor(
                Actor("agent", AGENTS[agent]["label"], agent, "LLM" if used == "llm" else "Rules")
            )
            try:
                record_event(
                    session,
                    t,
                    "agent_suggestion.created",
                    str(suggestion.id),
                    {
                        "agent": agent,
                        "kind": c.kind,
                        "title": c.title[:200],
                        "ref": c.ref,
                        "needs_approval": bool(c.action),
                    },
                )
            finally:
                reset_actor(token)
            seen.add(c.dedupe_key)
            result.created += 1
    if result.llm_calls and not result.errors:
        row.last_error = ""
    row.last_run_at = now
    await session.commit()
    return result
