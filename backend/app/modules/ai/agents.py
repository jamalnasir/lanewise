"""The agents. Each one finds situations with plain queries (the same for both engines), then
writes a suggestion with the company's engine:

- rules: templates and a fixed ranking. Free, instant, always available.
- llm: the configured model writes the text and, for dispatch, picks the driver from the
  candidates the rules found. Its answer is validated; anything off (an error, an invalid
  choice, the monthly limit) falls back to rules for that suggestion, and the note says why.

What happens next depends on the capability's autonomy level (policy.py): information only
(observe), wait for a person's approval, or approve itself (autonomous, only for low-risk
kinds). The finders' thresholds are the agent's guardrails. `run(dry_run=True)` works out the
same suggestions without saving, sending or calling the LLM.
"""

import json
import logging
import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.crypto import unseal_json
from app.core.db import utcnow
from app.core.errors import DomainError
from app.core.outbox import Actor, record_event, reset_actor, set_actor
from app.modules.ai import policy, providers
from app.modules.ai.models import AgentSuggestion, AISettings, Engine, SuggestionStatus
from app.modules.ai.providers import LLMConfig, LLMError
from app.modules.crm.models import Customer
from app.modules.fleet import service as fleet
from app.modules.fleet.models import Driver, VehicleStatus
from app.modules.insights.api import collect_exceptions
from app.modules.shipments.models import Shipment, ShipmentEvent
from app.modules.shipments.models import ShipmentStatus as S
from app.modules.workspace.models import CompanyProfile

log = logging.getLogger(__name__)
KEY_PURPOSE = "ai-provider-key"
MAX_LLM_CALLS_PER_RUN = 12
DISMISS_QUIET_HOURS = 24  # a dismissed suggestion isn't offered again for this long

AGENTS: dict[str, dict[str, str]] = {
    "dispatch": {
        "label": "Dispatch agent",
        "role": "Covers loads that have no driver yet",
        "mission": "Make sure every load has a driver and a working truck before pickup.",
        "description": "Finds loads picking up in the next 24 hours with no driver and suggests "
        "the best available driver and truck.",
    },
    "customer": {
        "label": "Customer agent",
        "role": "Tells customers about late and failed deliveries",
        "mission": "Keep customers told about delays and failed deliveries before they ask.",
        "description": "Drafts an update email to the customer when a load runs 30+ minutes "
        "late or a delivery fails. You review the email before it's sent.",
    },
    "fleet": {
        "label": "Fleet agent",
        "role": "Watches service, fuel and driver documents",
        "mission": "Keep trucks serviced and fuelled and drivers' documents current, so "
        "nothing stops a load.",
        "description": "Watches service dates, mileage and driver documents; suggests taking a "
        "truck into the shop before service is overdue.",
    },
    "route": {
        "label": "Route agent",
        "role": "Finds faster stop orders for planned routes",
        "mission": "Keep routes short and inside customer windows.",
        "description": "Checks today's and tomorrow's route plans that haven't left and proposes "
        "a faster stop order when it saves real drive time or gets a late stop into its window.",
    },
    "exception": {
        "label": "Exception agent",
        "role": "Works through failed deliveries and other exceptions",
        "mission": "Get failed deliveries rebooked and make sure no critical exception sits "
        "open unnoticed.",
        "description": "Proposes rebooking a failed delivery for the next operating day, and "
        "flags critical exceptions that stay open too long.",
    },
    # The id stays "briefing" so existing suggestions, settings and links keep working.
    "briefing": {
        "label": "Operations analyst",
        "role": "Explains how the operation is doing, in plain words",
        "mission": "Give the team a short, current picture of what needs attention and how "
        "yesterday went.",
        "description": "Writes a short briefing from the open exceptions, and once a day an "
        "on-time report on yesterday's deliveries.",
    },
    "stock": {
        "label": "Stock agent",
        "role": "Watches stock levels, counts and pick lists",
        "mission": "Keep products in stock, bins counted and pick lists moving.",
        "description": "Flags products at or below their low-stock level, proposes a cycle count "
        "when bins are due, and flags pick lists left waiting.",
    },
    "returns": {
        "label": "Returns agent",
        "role": "Keeps return requests moving",
        "mission": "Give every buyer a quick answer on their return and get the goods back.",
        "description": "Flags return requests waiting for a decision and proposes approving the "
        "clear ones (damaged, wrong or not as described). Flags returns whose label went out "
        "but never arrived. It never buys a label.",
    },
    "orders": {
        "label": "Orders agent",
        "role": "Watches store orders and store connections",
        "mission": "Ship store orders on time and keep buyers able to see their tracking.",
        "description": "Flags store orders waiting too long to ship, retries tracking updates "
        "a store rejected, and flags stores that stopped syncing.",
    },
    "coldchain": {
        "label": "Cold chain agent",
        "role": "Watches temperatures on live loads",
        "mission": "Catch temperature problems while there's still time to save the load.",
        "description": "Flags loads reading outside their temperature range and sensors that "
        "are offline or low on battery, and drafts a note to the customer when an excursion "
        "lasts. You review the email before it's sent.",
    },
    "inbox": {
        "label": "Inbox agent",
        "role": "Drafts replies to customer messages",
        "mission": "Make sure no customer message waits long for an answer.",
        "description": "Drafts a reply, from the shipment's real status, to customer emails "
        "nobody has answered. You review it before it's sent.",
    },
    "account": {
        "label": "Account agent",
        "role": "Watches customer accounts",
        "mission": "Spot accounts that need attention before they're lost.",
        "description": "Flags contracts renewing soon and customers whose health score is low or "
        "whose shipping volume dropped sharply.",
    },
    "credit": {
        "label": "Credit agent",
        "role": "Watches your prepaid Lanewise credit",
        "mission": "Never let labels stop because the credit ran out.",
        "description": "Warns when the prepaid credit is below its alert level or will run out "
        "soon at the current label rate. It never adds credit by itself.",
    },
    "customs": {
        "label": "Customs agent",
        "role": "Checks paperwork on cross-border loads",
        "mission": "No cross-border load leaves without its customs paperwork.",
        "description": "Flags loads crossing a border soon that have no customs declaration or "
        "are missing HS codes.",
    },
}

# Kinds whose suggestion is an email a person can edit before it's sent.
EMAIL_KINDS = ("email_customer", "cold_chain_email", "reply_message")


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
    auto_approved: int = 0
    already_open: int = 0
    paused: bool = False
    errors: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)  # what the guardrails held back
    preview: list[dict[str, Any]] = field(default_factory=list)  # dry run only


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


def unassigned_loads_query(t: uuid.UUID, now: datetime, row: AISettings | None = None):
    """Booked loads with no driver inside the dispatch agent's lookahead guardrails."""
    stmt = select(Shipment).where(
        Shipment.tenant_id == t,
        Shipment.status == S.BOOKED,
        Shipment.driver_id.is_(None),
    )
    ahead_on, ahead = policy.guardrail(row, "dispatch", "lookahead_hours")
    if ahead_on:
        stmt = stmt.where(Shipment.pickup_window_start <= now + timedelta(hours=int(ahead)))
    lead_on, lead = policy.guardrail(row, "dispatch", "min_lead_hours")
    if lead_on:
        stmt = stmt.where(Shipment.pickup_window_start >= now + timedelta(hours=int(lead)))
    return stmt


async def find_dispatch(
    session: AsyncSession, t: uuid.UUID, now: datetime, row: AISettings | None = None
) -> list[Candidate]:
    loads = list(
        await session.scalars(
            unassigned_loads_query(t, now, row).order_by(Shipment.pickup_window_start)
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
    session: AsyncSession,
    t: uuid.UUID,
    now: datetime,
    company: str,
    row: AISettings | None = None,
) -> list[Candidate]:
    loads = list(
        await session.scalars(
            select(Shipment).where(
                Shipment.tenant_id == t,
                Shipment.status.in_((S.PICKED_UP, S.IN_TRANSIT, S.OUT_FOR_DELIVERY, S.FAILED)),
            )
        )
    )
    late_on, late = policy.guardrail(row, "customer", "late_minutes")
    loads = [s for s in loads if s.status == S.FAILED or (late_on and s.delay_minutes >= int(late))]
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
                f"Sorry for the inconvenience.\n\n{signoff(company)}"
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
                f"know if anything changes.\n\nThanks for your patience.\n\n{signoff(company)}"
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


async def find_fleet(
    session: AsyncSession, t: uuid.UUID, now: datetime, row: AISettings | None = None
) -> list[Candidate]:
    today = now.date()
    days_on, service_days = policy.guardrail(row, "fleet", "service_days")
    miles_on, service_miles = policy.guardrail(row, "fleet", "service_miles")
    docs_on, doc_days = policy.guardrail(row, "fleet", "document_days")
    fuel_on, fuel_pct = policy.guardrail(row, "fleet", "low_fuel_pct")
    out = []
    vehicles = await fleet.list_vehicles(session, t)
    vstats = await fleet.vehicle_stats(session, t, [v.id for v in vehicles])
    for v in vehicles:
        if v.status != VehicleStatus.IN_SERVICE:
            continue
        if fuel_on and v.fuel_pct is not None and v.fuel_pct < int(fuel_pct):
            stamp = v.updated_at.strftime("%Y%m%d%H%M") if v.updated_at else ""
            out.append(
                Candidate(
                    agent="fleet",
                    kind="low_fuel",
                    dedupe_key=f"fuel:{v.id}:{v.fuel_pct}:{stamp}",  # one per reading
                    href=f"/vehicles/{v.id}",
                    ref=v.code,
                    title=f"{v.code} is at {v.fuel_pct}% fuel",
                    body=(
                        f"{fleet.vehicle_label(v)} last reported {v.fuel_pct}% fuel, below "
                        f"the {int(fuel_pct)}% alert level. Plan a fuel stop before its next "
                        "load."
                    ),
                    impact="Avoid running dry",
                    facts={"vehicle": fleet.vehicle_label(v), "fuel_pct": v.fuel_pct},
                )
            )
        reasons = []
        if (
            days_on
            and v.next_service_on is not None
            and (v.next_service_on - today).days <= int(service_days)
        ):
            days = (v.next_service_on - today).days
            reasons.append(
                f"service overdue since {v.next_service_on.isoformat()}"
                if days < 0
                else f"service due {'today' if days == 0 else f'in {days} days'}"
            )
        if (
            miles_on
            and v.next_service_mi is not None
            and v.next_service_mi - v.odometer_mi <= int(service_miles)
        ):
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
        for alert in driver_document_alerts(d, today, int(doc_days) if docs_on else None):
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


def driver_document_alerts(d: Driver, today: date, within_days: int | None) -> list[str]:
    """Expired documents, and (when `within_days` is set) ones expiring that soon. Same text
    as fleet.driver_alerts, so suggestions keep their keys."""
    alerts = []
    for label, when in (("Licence", d.license_expires_on), ("Medical card", d.medical_expires_on)):
        if when is None:
            continue
        days = (when - today).days
        if days < 0:
            alerts.append(f"{label} expired {when.isoformat()}")
        elif within_days is not None and days <= within_days:
            alerts.append(f"{label} expires in {days} day{'s' if days != 1 else ''}")
    return alerts


async def find_briefing(
    session: AsyncSession, t: uuid.UUID, now: datetime, row: AISettings | None = None
) -> list[Candidate]:
    return await _exceptions_briefing(session, t, now, row) + await find_daily_report(
        session, t, now
    )


async def _exceptions_briefing(
    session: AsyncSession, t: uuid.UUID, now: datetime, row: AISettings | None = None
) -> list[Candidate]:
    ex = await collect_exceptions(session, t)
    if not ex.items:
        return []
    min_on, minimum = policy.guardrail(row, "briefing", "min_exceptions")
    if min_on and ex.counts.all < int(minimum):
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


async def _profile(session: AsyncSession, t: uuid.UUID) -> CompanyProfile | None:
    return await session.scalar(select(CompanyProfile).where(CompanyProfile.tenant_id == t))


def _zone(profile: CompanyProfile | None) -> ZoneInfo:
    from app.modules.workspace.notify import company_zone

    return company_zone(profile)


def _day(d: date) -> str:
    return f"{d:%a} {d.day} {d:%b}"  # "Thu 3 Dec"


def _hhmm(dt: datetime) -> str:
    return f"{dt:%H:%M}"


def _duration(minutes: float) -> str:
    m = int(minutes)
    return f"{m // 60} h {m % 60:02d} min" if m >= 60 else f"{m} min"


WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
FALLBACK_OPERATING_DAYS = WEEKDAYS[:5]  # without a company profile: Monday to Friday


def operating_days(profile: CompanyProfile | None) -> set[int]:
    """The company's operating weekdays (0 = Monday)."""
    days = (profile.operating_days if profile else None) or FALLBACK_OPERATING_DAYS
    out = {WEEKDAYS.index(d) for d in days if d in WEEKDAYS}
    return out or set(range(5))


def business_day(start: date, ahead: int, days: set[int]) -> date:
    """The `ahead`-th operating day after `start`."""
    d, n = start, 0
    for _ in range(400):
        d += timedelta(days=1)
        if d.weekday() in days:
            n += 1
            if n >= ahead:
                return d
    return start + timedelta(days=ahead)


async def find_route(
    session: AsyncSession, t: uuid.UUID, now: datetime, row: AISettings | None = None
) -> list[Candidate]:
    """Today's and tomorrow's route plans that haven't left, where the planner's optimizer finds
    an order that saves at least the guardrail's minutes or gets a late stop into its window."""
    from app.modules.routeplans import service as routeplans
    from app.modules.routeplans.models import PlanStatus, RoutePlan

    local = now.astimezone(_zone(await _profile(session, t)))
    today = local.date()
    plans = await session.scalars(
        select(RoutePlan)
        .where(
            RoutePlan.tenant_id == t,
            RoutePlan.plan_date >= today,
            RoutePlan.plan_date <= today + timedelta(days=1),
            RoutePlan.status.in_((PlanStatus.DRAFT, PlanStatus.SCHEDULED)),
        )
        .order_by(RoutePlan.plan_date, RoutePlan.depart_time, RoutePlan.code)
    )
    min_on, min_saving = policy.guardrail(row, "route", "min_saving_minutes")
    keep_windows, _ = policy.guardrail(row, "route", "keep_windows")
    threshold = int(min_saving) if min_on else 1
    out = []
    for plan in plans:
        if plan.plan_date == today and plan.depart_time <= local.time().replace(tzinfo=None):
            continue  # already left (or leaving now): the driver has the order
        if len(plan.stops) < 2:
            continue
        p = await routeplans.best_order(plan)
        if not p.changed:
            continue
        cur, best = p.current, p.best
        late_before = {i for i, v in zip(cur.order, cur.visits, strict=True) if not v.in_window}
        late_after = {i for i, v in zip(best.order, best.visits, strict=True) if not v.in_window}
        if keep_windows and late_after - late_before:
            continue  # it would make a stop late that is on time now
        saved = round((cur.drive_seconds - best.drive_seconds) / 60)
        fixed = len(late_before - late_after)
        fewer_late = len(late_after) < len(late_before)
        if saved < threshold and not fewer_late:
            continue
        miles_before = cur.distance_m / routeplans.MILES
        miles_after = best.distance_m / routeplans.MILES
        moved = [p.stops[i].name for n, i in enumerate(best.order) if i != n]  # new position
        more = " and others" if len(moved) > 4 else ""
        when = "today" if plan.plan_date == today else "tomorrow"
        depart = routeplans.clock(routeplans.minutes(plan.depart_time))
        gains = []
        if saved >= 1:
            gains.append(f"saves {saved} min")
        if fewer_late:
            gains.append(f"{fixed} late stop{'s' if fixed != 1 else ''} back in window")
        body = (
            f"{plan.code} {plan.name} ({when}, departs {depart}, {len(p.stops)} stops). "
            f"A new stop order takes the drive from {round(cur.drive_seconds / 60)} to "
            f"{round(best.drive_seconds / 60)} min and from {miles_before:.1f} to "
            f"{miles_after:.1f} mi. Late stops: {len(late_before)} now, {len(late_after)} "
            "with the new order."
            + (f" Moves {', '.join(moved[:4])}{more}." if moved else "")
            + (
                ""
                if p.roads
                else " Drive times are estimates; the road routing engine wasn't available."
            )
        )
        signature = ",".join(p.order) + "|" + ",".join(str(s.id) for s in p.stops) + "|" + depart
        out.append(
            Candidate(
                agent="route",
                kind="resequence_route",
                dedupe_key=f"route:{plan.id}:{uuid.uuid5(uuid.NAMESPACE_URL, signature)}",
                href=f"/routes?plan={plan.id}",
                ref=plan.code,
                title=f"Re-order {plan.code} · {' · '.join(gains)}",
                body=body,
                impact=f"−{saved} min" if saved >= 1 else gains[-1],
                action={
                    "type": "resequence_route",
                    "plan_id": str(plan.id),
                    "order": p.order,
                    "from_order": [str(s.id) for s in p.stops],
                    "depart": depart,
                },
                facts={
                    "route": f"{plan.code} {plan.name}",
                    "day": when,
                    "departs": depart,
                    "stops": len(p.stops),
                    "drive_minutes_now": round(cur.drive_seconds / 60),
                    "drive_minutes_new": round(best.drive_seconds / 60),
                    "minutes_saved": saved,
                    "miles_now": round(miles_before, 1),
                    "miles_new": round(miles_after, 1),
                    "late_stops_now": len(late_before),
                    "late_stops_new": len(late_after),
                    "stops_moved": moved,
                    "road_times": p.roads,
                },
            )
        )
    return out


async def _failed_at(
    session: AsyncSession, t: uuid.UUID, ids: list[uuid.UUID]
) -> dict[uuid.UUID, datetime]:
    """When each shipment last became a failed delivery, from its timeline."""
    if not ids:
        return {}
    rows = await session.execute(
        select(ShipmentEvent.shipment_id, func.max(ShipmentEvent.occurred_at))
        .where(
            ShipmentEvent.tenant_id == t,
            ShipmentEvent.shipment_id.in_(ids),
            ShipmentEvent.status == S.FAILED,
        )
        .group_by(ShipmentEvent.shipment_id)
    )
    return {sid: at for sid, at in rows if at is not None}


async def find_exception(
    session: AsyncSession, t: uuid.UUID, now: datetime, row: AISettings | None = None
) -> list[Candidate]:
    profile = await _profile(session, t)
    z = _zone(profile)
    failed = list(
        await session.scalars(
            select(Shipment)
            .where(Shipment.tenant_id == t, Shipment.status == S.FAILED)
            .order_by(Shipment.updated_at)
        )
    )
    failed_at = await _failed_at(session, t, [s.id for s in failed])
    customers = await _customer_names(session, t, {s.customer_id for s in failed})
    days_on, days = policy.guardrail(row, "exception", "rebook_days")
    ahead = int(days) if days_on else 1
    new_date = business_day(now.astimezone(z).date(), ahead, operating_days(profile))
    out = []
    for s in failed:
        old_start = s.delivery_window_start.astimezone(z)
        start = datetime.combine(new_date, old_start.time().replace(tzinfo=None), z)
        end = start + (s.delivery_window_end - s.delivery_window_start)
        when = f"{_day(new_date)}, {_hhmm(start)}–{_hhmm(end.astimezone(z))}"
        since = failed_at.get(s.id) or s.updated_at
        who = customers.get(s.customer_id, "the customer")
        assigned = s.driver_id is not None or bool(s.driver_name)
        minutes_ago = (now - since).total_seconds() / 60
        ago = f"{_duration(minutes_ago)} ago" if minutes_ago >= 1 else "just now"
        out.append(
            Candidate(
                agent="exception",
                kind="rebook_delivery",
                dedupe_key=f"rebook:{s.id}:{since:%Y%m%d%H%M}:{new_date.isoformat()}",
                href=f"/shipments/{s.id}",
                ref=s.number,
                title=f"Rebook {s.number} for {_day(new_date)}",
                body=(
                    f"{s.number} for {who} failed at {s.destination_name}, "
                    f"{s.destination_city}"
                    + (f" ({s.status_note.lower()})" if s.status_note else "")
                    + f", {ago}. Rebook it for {when}: "
                    + ("the next operating day" if ahead == 1 else f"{ahead} operating days ahead")
                    + ", same time of day as the original window. It goes back to "
                    + (
                        "assigned" + (f", with {s.driver_name}." if s.driver_name else ".")
                        if assigned
                        else "booked, waiting for a driver."
                    )
                ),
                impact="Redelivery booked",
                action={
                    "type": "rebook_delivery",
                    "shipment_id": str(s.id),
                    "window_start": start.astimezone(UTC).isoformat(),
                    "window_end": end.astimezone(UTC).isoformat(),
                    "when": when,
                },
                facts={
                    "shipment": s.number,
                    "customer": who,
                    "destination": f"{s.destination_name}, {s.destination_city}",
                    "reason": s.status_note,
                    "failed": ago,
                    "new_delivery_window": when,
                    "operating_days_ahead": ahead,
                    "driver": s.driver_name or None,
                },
            )
        )

    on, minutes = policy.guardrail(row, "exception", "escalate_minutes")
    limit = int(minutes) if on else 0
    ex = await collect_exceptions(session, t)
    for e in ex.items:
        if e.severity != "critical":
            continue
        since = e.occurred_at
        if e.kind == "failed_delivery":
            sid = uuid.UUID(e.id.split(":", 1)[1])
            since = failed_at.get(sid) or since
        if since is None:
            continue  # no way to tell how long it has been open
        age = (now - since).total_seconds() / 60
        if age < limit:
            continue
        out.append(
            Candidate(
                agent="exception",
                kind="escalate_exception",
                # One post per exception while it stays open; it opening again posts again.
                dedupe_key=f"escalate:{e.id}:{since:%Y%m%d%H%M}",
                href=e.href,
                ref=e.ref,
                title=f"{e.ref}: {e.title[0].lower() + e.title[1:]}, open {_duration(age)}",
                body=(
                    f"{e.title} ({e.detail}) has been open for {_duration(age)}"
                    + (f", past the {limit} min escalation point" if limit else "")
                    + f". {e.impact}."
                    + (f" Driver: {e.owner}." if e.owner else "")
                ),
                impact=f"Critical · {_duration(age)}",
                facts={
                    "exception": e.title,
                    "kind": e.kind,
                    "severity": e.severity,
                    "ref": e.ref,
                    "detail": e.detail,
                    "impact": e.impact,
                    "open_minutes": int(age),
                    "escalate_after_minutes": limit,
                    "owner": e.owner,
                },
            )
        )
    return out


DEFAULT_REPORT_TIME = time(7, 0)  # company time, when the company's opening time isn't known


async def find_daily_report(session: AsyncSession, t: uuid.UUID, now: datetime) -> list[Candidate]:
    """Yesterday's deliveries and on-time rate against the 7 days before, once a day after the
    company opens. On time means delivered with no delay, as in analytics."""
    profile = await _profile(session, t)
    z = _zone(profile)
    local = now.astimezone(z)
    opens = DEFAULT_REPORT_TIME
    if profile is not None and profile.opens_at:
        opens = policy._hm(profile.opens_at)
    if local.time().replace(tzinfo=None) < opens:
        return []
    today = local.date()
    yesterday = today - timedelta(days=1)
    start = datetime.combine(today - timedelta(days=8), time(0), z)
    end = datetime.combine(today, time(0), z)
    rows = list(
        await session.scalars(
            select(Shipment).where(
                Shipment.tenant_id == t,
                Shipment.status == S.DELIVERED,
                Shipment.delivery_window_start >= start.astimezone(UTC),
                Shipment.delivery_window_start < end.astimezone(UTC),
            )
        )
    )
    day_of = {s.id: s.delivery_window_start.astimezone(z).date() for s in rows}
    yday = [s for s in rows if day_of[s.id] == yesterday]
    if not yday:
        return []  # nothing was delivered yesterday: nothing to report
    week = [s for s in rows if day_of[s.id] < yesterday]
    on_time = sum(1 for s in yday if s.delay_minutes == 0)
    rate = round(on_time / len(yday) * 100)
    week_rate = (
        round(sum(1 for s in week if s.delay_minutes == 0) / len(week) * 100) if week else None
    )
    lanes: dict[str, list[int]] = {}
    for s in yday:
        if s.delay_minutes > 0:
            lanes.setdefault(f"{s.origin_city} → {s.destination_city}", []).append(s.delay_minutes)
    top = sorted(lanes.items(), key=lambda x: (-len(x[1]), -sum(x[1]), x[0]))[:3]
    if week_rate is None:
        change = "There were no deliveries in the 7 days before to compare with."
    else:
        diff = rate - week_rate
        direction = (
            "the same as"
            if diff == 0
            else f"{abs(diff)} point{'s' if abs(diff) != 1 else ''} "
            + ("above" if diff > 0 else "below")
        )
        change = (
            f"That's {direction} the previous 7 days ({week_rate}% across {len(week)} deliveries)."
        )
    late_lines = [
        f"- {lane}: {len(d)} late, {round(sum(d) / len(d))} min on average" for lane, d in top
    ]
    body = (
        f"Yesterday ({_day(yesterday)}): {len(yday)} deliver{'ies' if len(yday) != 1 else 'y'}, "
        f"{on_time} on time ({rate}%). {change}\n\n"
        + ("Lanes that ran late:\n" + "\n".join(late_lines) if top else "No deliveries ran late.")
    )
    return [
        Candidate(
            agent="briefing",
            kind="daily_report",
            dedupe_key=f"daily:{yesterday.isoformat()}",  # at most one a day
            href="/analytics",
            ref=_day(yesterday),
            title=f"Daily on-time report · {_day(yesterday)}: {rate}% on time",
            body=body,
            impact=f"{rate}% on time",
            facts={
                "day": _day(yesterday),
                "delivered": len(yday),
                "on_time": on_time,
                "on_time_pct": rate,
                "previous_7_days_on_time_pct": week_rate,
                "previous_7_days_delivered": len(week),
                "late_lanes": [
                    {"lane": lane, "late": len(d), "avg_delay_minutes": round(sum(d) / len(d))}
                    for lane, d in top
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
    if c.kind == "reply_message":
        return (
            "Draft a reply to a customer's email. Their message and the facts you may use:\n"
            f"{facts}\n\nAnswer what they asked from the facts only; if the facts don't answer "
            "it, say you're checking and will follow up. Sign off as "
            f"{signoff(str(c.facts.get('company') or ''))}. Under 110 words. Reply as "
            '{"body": "<the email, plain text with line breaks>"}'
        )
    if c.kind in EMAIL_KINDS:
        return (
            f"Write an email to a customer contact about their shipment.\nFacts:\n{facts}\n\n"
            "Apologise briefly, say what happened and what happens next. Sign off as "
            f"{signoff(str(c.facts.get('company') or ''))}. Under 120 words. Reply as "
            '{"subject": "<= 90 chars", "body": "<the email, plain text with line breaks>"}'
        )
    if c.kind == "briefing":
        return (
            f"Write the shift briefing from these open exceptions:\n{facts}\n\n3 to 5 "
            "sentences: the overall picture first, then the two or three things to handle "
            'first and why. Reply as {"body": "<the briefing>"}'
        )
    if c.kind == "daily_report":
        return (
            f"Write yesterday's on-time report for the operations team from these figures:\n"
            f"{facts}\n\n3 to 5 sentences: deliveries and the on-time rate, the change "
            "against the previous 7 days, then the lanes that ran late. Use the numbers exactly "
            'as given. Reply as {"body": "<the report>"}'
        )
    if c.kind == "resequence_route":
        return (
            f"A planned route can be driven in a better stop order.\nFacts:\n{facts}\n\n"
            "Tell the dispatcher what the new order changes: drive time and miles saved and "
            "any late stops it fixes, with the numbers exactly as given. Reply as "
            f'{{"title": "<= 80 chars, must include {c.ref}, e.g. Re-order {c.ref} · saves '
            '18 min>", "body": "<1-2 sentences>"}'
        )
    if c.kind == "rebook_delivery":
        return (
            f"A delivery failed and can be rebooked.\nFacts:\n{facts}\n\nTell the "
            "dispatcher what happened and the proposed new delivery time, exactly as given. "
            f'Reply as {{"title": "<= 80 chars, must include {c.ref}", "body": "<1-2 '
            'sentences>"}'
        )
    if c.kind == "escalate_exception":
        return (
            "A critical exception has been open longer than the team's escalation limit.\n"
            f"Facts:\n{facts}\n\nSay what it is, how long it has been open and what is at "
            "stake, so someone picks it up now. Reply as "
            '{"title": "<= 80 chars", "body": "<1-2 sentences>"}'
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
    elif c.kind == "reply_message":
        c.body = text("body", 4000) or c.body
    elif c.kind in EMAIL_KINDS:
        c.action = {**c.action, "subject": text("subject", 150)}
        c.body = text("body", 4000) or c.body
    elif c.kind in ("briefing", "daily_report"):
        c.body = text("body", 1500) or c.body
    elif c.kind in ("resequence_route", "rebook_delivery"):
        title = text("title", 120) or c.title
        if c.ref in title:  # otherwise keep the rules title, which names the route or load
            c.title = title
        c.body = text("body", 600) or c.body
    else:
        c.title = text("title", 120) or c.title
        c.body = text("body", 600) or c.body


# ---------------------------------------------------------------- run

EXPLAIN = (
    " Always include one short sentence saying which of the given facts led to the suggestion."
)


def signoff(name: str) -> str:
    """Sign as "<sender> dispatch", unless the sender name already says it ("Bayline Dispatch")."""
    name = name.strip()
    return name if name.lower().endswith("dispatch") else f"{name} dispatch"


FINDERS = (
    "dispatch",
    "customer",
    "fleet",
    "route",
    "exception",
    "briefing",
    "stock",
    "returns",
    "orders",
    "coldchain",
    "inbox",
    "account",
    "credit",
    "customs",
)


async def _find(
    agent: str,
    session: AsyncSession,
    t: uuid.UUID,
    now: datetime,
    company: str,
    row: AISettings,
) -> list[Candidate]:
    if agent == "dispatch":
        return await find_dispatch(session, t, now, row)
    if agent == "customer":
        return await find_customer(session, t, now, company, row)
    if agent == "fleet":
        return await find_fleet(session, t, now, row)
    if agent == "route":
        return await find_route(session, t, now, row)
    if agent == "exception":
        return await find_exception(session, t, now, row)
    if agent == "briefing":
        return await find_briefing(session, t, now, row)
    from app.modules.ai import more_agents  # it imports this module

    if agent == "coldchain":
        return await more_agents.find_coldchain(session, t, now, company, row)
    if agent == "inbox":
        return await more_agents.find_inbox(session, t, now, company, row)
    finder = {
        "stock": more_agents.find_stock,
        "returns": more_agents.find_returns,
        "orders": more_agents.find_orders,
        "account": more_agents.find_account,
        "credit": more_agents.find_credit,
        "customs": more_agents.find_customs,
    }[agent]
    return await finder(session, t, now, row)


async def company_now(session: AsyncSession, t: uuid.UUID) -> datetime:
    """Now in the company's time zone."""
    from app.modules.workspace.notify import company_zone

    profile = await session.scalar(select(CompanyProfile).where(CompanyProfile.tenant_id == t))
    return utcnow().astimezone(company_zone(profile))


async def quiet_hours_note(session: AsyncSession, t: uuid.UUID, row: AISettings) -> str:
    """Why customer emails are held right now ('' when they aren't)."""
    on, value = policy.guardrail(row, "customer", "quiet_hours")
    if not on or not policy.in_time_range(str(value), await company_now(session, t)):
        return ""
    start, _, end = str(value).partition("-")
    return f"Quiet hours ({start}–{end} company time): customer emails aren't drafted or sent now"


def _outcome(c: Candidate, level: str) -> tuple[str, str]:
    """info (no action), ask (waits for a person) or auto (the agent approves it)."""
    if level == "autonomous":
        if c.kind == "vehicle_in_shop" and c.facts.get("on_the_road"):
            return "ask", "Autonomous, but the truck is on a load, so a person books it in"
        return "auto", ""
    return ("ask", "") if c.action else ("info", "")


def _preview(c: Candidate, level: str, outcome: str, note: str) -> dict[str, Any]:
    return {
        "agent": c.agent,
        "kind": c.kind,
        "title": c.title[:200],
        "body": c.body,
        "impact": c.impact[:120],
        "ref": c.ref[:60],
        "href": c.href,
        "level": level,
        "outcome": outcome,
        "note": note,
    }


async def _auto_approve(
    session: AsyncSession, t: uuid.UUID, s: AgentSuggestion, company: str, result: RunResult
) -> AISettings:
    """The agent approves its own suggestion, as itself. Returns the settings row again, since
    a failed approval rolls the session back."""
    from app.modules.ai import service  # service imports this module

    label = AGENTS[s.agent]["label"]
    title = s.title
    await session.commit()  # keep this run's suggestions whatever happens next
    token = set_actor(Actor("agent", label, s.agent, "Autonomous · policy"))
    try:
        await service.approve(
            session, t, s, by=f"{label} · automatic", company=company, automatic=True
        )
        result.auto_approved += 1
    except DomainError as exc:
        result.errors.append(f"{label} couldn't carry out “{title}”: {exc.message}")
    finally:
        reset_actor(token)
    return await get_settings_row(session, t)


async def run(
    session: AsyncSession,
    t: uuid.UUID,
    company: str,
    only: str | None = None,
    *,
    dry_run: bool = False,
) -> RunResult:
    """Finds situations for every enabled agent, writes new suggestions (information only,
    waiting for approval, or approved by the agent, per the autonomy levels), and expires open
    ones whose situation has gone away.

    Nothing runs while the workspace has paused its agents. `dry_run` works out what would be
    suggested (with rules, for disabled agents too) and saves, sends and calls nothing."""
    row = await get_settings_row(session, t)
    now = utcnow()
    result = RunResult()
    if row.paused and not dry_run:
        result.paused = True
        await session.commit()
        return result
    cfg: LLMConfig | None = None
    for agent in FINDERS:
        if only and agent != only:
            continue
        if not dry_run and not agent_config(row, agent).get("enabled", True):
            continue
        candidates = await _find(agent, session, t, now, company, row)
        held = await quiet_hours_note(session, t, row) if agent == "customer" else ""
        if held:
            result.notes.append(held)
        keys = {c.dedupe_key for c in candidates}
        existing = list(
            await session.scalars(
                select(AgentSuggestion).where(
                    AgentSuggestion.tenant_id == t, AgentSuggestion.agent == agent
                )
            )
        )
        open_keys = {s.dedupe_key for s in existing if s.status == SuggestionStatus.OPEN}
        for s in existing:
            # "logged:" drafts come from a person logging an exception, not from a finder; they
            # stay until someone sends or dismisses them.
            if (
                s.status == SuggestionStatus.OPEN
                and s.dedupe_key not in keys
                and not s.dedupe_key.startswith("logged:")
            ):
                result.expired += 1
                if not dry_run:
                    s.status = SuggestionStatus.EXPIRED
                    s.resolved_at = now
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
                result.already_open += c.dedupe_key in open_keys
                continue
            level = policy.effective_level(row, c.kind)
            if held:
                if dry_run:
                    result.preview.append(_preview(c, level, "held", held))
                continue
            if dry_run:
                if level == "observe":
                    c.action = {}
                outcome, why = _outcome(c, level)
                result.preview.append(_preview(c, level, outcome, why))
                seen.add(c.dedupe_key)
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
                    system = SYSTEM.format(company=company)
                    if row.explain_recommendations and c.kind not in EMAIL_KINDS:
                        system += EXPLAIN
                    try:
                        result.llm_calls += 1
                        reply = await providers.complete(cfg, system, _prompt(c))
                        record_usage(row, reply)
                        _apply_llm(c, providers.parse_json(reply.text))
                        used, model = "llm", row.model
                    except LLMError as exc:
                        used, note = "rules_fallback", f"Rules used: {exc.message}"
                        row.last_error = exc.message[:500]
                        result.errors.append(exc.message)
                if used == "rules_fallback":
                    result.fallbacks += 1
            if level == "observe":
                c.action = {}  # information only
            outcome, why = _outcome(c, level)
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
                note=(note or why)[:500],
                href=c.href,
                ref=c.ref[:60],
                level=level,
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
                        "level": level,
                        "needs_approval": outcome == "ask",
                    },
                )
            finally:
                reset_actor(token)
            seen.add(c.dedupe_key)
            result.created += 1
            if outcome == "auto":
                row = await _auto_approve(session, t, suggestion, company, result)
    if dry_run:
        await session.rollback()  # nothing from a test run is kept
        return result
    if result.llm_calls and not result.errors:
        row.last_error = ""
    row.last_run_at = now
    await session.commit()
    return result
