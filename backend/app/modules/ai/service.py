"""AI settings changes and acting on suggestions."""

import time
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crypto import seal_json
from app.core.db import utcnow
from app.core.email import EmailMessage, get_email_sender
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.modules.ai import agents, policy, providers
from app.modules.ai.models import AgentSuggestion, AISettings, Engine, SuggestionStatus
from app.modules.ai.providers import LLMConfig, LLMError
from app.modules.crm.models import Contact
from app.modules.fleet import service as fleet
from app.modules.fleet.models import VehicleStatus
from app.modules.inbox import service as inbox
from app.modules.routeplans import service as routeplans
from app.modules.routeplans.models import PlanStatus
from app.modules.shipments import service as shipments
from app.modules.shipments.models import ShipmentStatus
from app.modules.workspace.service import customer_identity


class AIConnectionError(DomainError):
    status_code = 400
    code = "ai_connection_failed"


@dataclass(frozen=True)
class TestResult:
    ok: bool
    message: str
    latency_ms: int = 0


async def test_connection(cfg: LLMConfig) -> TestResult:
    started = time.monotonic()
    try:
        reply = await providers.verify(cfg)
    except LLMError as exc:
        return TestResult(False, exc.message)
    ms = int((time.monotonic() - started) * 1000)
    return TestResult(True, f"Connected · {cfg.model} replied “{reply.text[:40]}”", ms)


async def update_settings(
    session: AsyncSession,
    t: uuid.UUID,
    *,
    engine: str,
    provider: str,
    model: str,
    base_url: str,
    api_key: str | None,
    clear_key: bool,
    agent_settings: dict[str, dict[str, Any]],
    auto_run: bool,
    monthly_call_limit: int,
    by: uuid.UUID,
) -> AISettings:
    row = await agents.get_settings_row(session, t)
    key = (api_key or "").strip()
    connection_changed = bool(key) or (row.provider, row.model, row.base_url) != (
        provider,
        model.strip(),
        base_url.strip(),
    )
    if provider != row.provider and not key:
        clear_key = True  # a key belongs to one provider
    row.provider, row.model, row.base_url = provider, model.strip(), base_url.strip()
    if clear_key:
        row.api_key_enc, row.key_hint = "", ""
    if key:
        row.api_key_enc = seal_json({"key": key}, agents.KEY_PURPOSE)
        row.key_hint = key[-4:]
    # Keep each agent's levels and guardrails; this form only sets on/off and the engine.
    merged = {a: agents.agent_config(row, a) for a in agents.AGENTS}
    for name, conf in agent_settings.items():
        if name in merged:
            merged[name] = {**merged[name], **conf}
    row.agents = merged
    row.engine = Engine(engine)
    row.auto_run = auto_run
    row.monthly_call_limit = monthly_call_limit
    uses_llm = any(agents.effective_engine(row, a) == Engine.LLM for a in agents.AGENTS)
    if uses_llm:
        why_not = agents.llm_ready(row)
        if why_not:
            raise DomainError(f"The LLM engine can't be used yet: {why_not}")
    if connection_changed and (uses_llm or key):
        # Only keep a provider setup that works.
        try:
            await providers.verify(agents.llm_config(row))
        except LLMError as exc:
            await session.rollback()
            raise AIConnectionError(exc.message) from exc
        row.last_error = ""
    record_event(
        session,
        t,
        "ai_settings.updated",
        str(row.id),
        {"engine": row.engine, "provider": row.provider, "model": row.model, "by": str(by)},
    )
    await session.commit()
    return row


async def get_suggestion(session: AsyncSession, t: uuid.UUID, sid: uuid.UUID) -> AgentSuggestion:
    s = await session.scalar(
        select(AgentSuggestion).where(AgentSuggestion.tenant_id == t, AgentSuggestion.id == sid)
    )
    if s is None:
        raise NotFound("Suggestion not found")
    return s


def _resolve(s: AgentSuggestion, status: SuggestionStatus, by: str, note: str = "") -> None:
    s.status = status
    s.resolved_by = by[:120]
    s.resolved_at = utcnow()
    if note:
        s.note = note[:500]


async def approve(
    session: AsyncSession,
    t: uuid.UUID,
    s: AgentSuggestion,
    *,
    by: str,
    company: str = "Lanewise",
    subject: str | None = None,
    body: str | None = None,
    automatic: bool = False,
) -> AgentSuggestion:
    """Does what the suggestion proposes. If that fails, the suggestion is kept as failed with
    the reason, and the error is raised. `automatic`: the agent approves it itself (its
    autonomy level allows it); the caller sets the agent as the actor."""
    if s.status != SuggestionStatus.OPEN:
        raise DomainError(f"This suggestion is already {s.status}")
    action = s.action or {}
    sid = s.id  # the rollback below expires `s`; reading its id then would hit the database
    if action.get("type") in ("email_customer", "reply_message"):
        held = await agents.quiet_hours_note(session, t, await agents.get_settings_row(session, t))
        if held:
            raise DomainError(held)  # not a failure: it can be sent after quiet hours
    try:
        match action.get("type"):
            case "assign_driver":
                shipment = await shipments.get_shipment(
                    session, t, uuid.UUID(action["shipment_id"])
                )
                if shipment.driver_id is not None:
                    raise DomainError(f"{shipment.number} already has a driver")
                vid = action.get("vehicle_id")
                await fleet.assign(
                    session,
                    t,
                    shipment,
                    uuid.UUID(action["driver_id"]),
                    uuid.UUID(vid) if vid else None,
                )
            case "email_customer":
                contact = await session.get(Contact, uuid.UUID(action["contact_id"]))
                if contact is None or not contact.email:
                    raise DomainError("That contact no longer has an email address")
                text = (body or s.body).strip()
                subj = (subject or action.get("subject") or "Shipment update").strip()
                from_name, reply_to = await customer_identity(session, t, company)
                await get_email_sender().send(
                    EmailMessage(
                        to=contact.email,
                        subject=subj,
                        text=text,
                        from_name=from_name,
                        reply_to=reply_to,
                    )
                )
                s.body = text
                s.action = {**action, "subject": subj, "to": contact.email}
                await inbox.log_outbound_email(  # shows in the customer's inbox thread
                    session,
                    t,
                    customer_id=contact.customer_id,
                    contact_id=contact.id,
                    shipment_id=inbox.shipment_id_from_href(s.href),
                    to=contact.email,
                    name=contact.name,
                    subject=subj,
                    body=text,
                    author=agents.AGENTS.get(s.agent, agents.AGENTS["customer"])["label"],
                    author_kind="agent",
                    approved_by=by,
                )
                record_event(
                    session,
                    t,
                    "customer.emailed",
                    action["customer_id"],
                    {"contact": str(contact.id), "by_agent": s.agent},
                )
            case "reply_message":
                c = await inbox.get_conversation(session, t, uuid.UUID(action["conversation_id"]))
                text = (body or s.body).strip()
                subj = (subject or action.get("subject") or "").strip()
                await inbox.reply(
                    session,
                    t,
                    c,
                    body=text,
                    subject=subj,
                    template_id=None,
                    author=f"{by} (drafted by {agents.AGENTS['inbox']['label']})"[:120],
                    company=company,
                )
                s.body = text
                s.action = {**action, "subject": subj}
            case "start_cycle_count":
                from app.modules.warehouse import counts
                from app.modules.warehouse.models import Warehouse

                w = await session.get(Warehouse, uuid.UUID(action["warehouse_id"]))
                if w is None or w.tenant_id != t:
                    raise DomainError("That warehouse no longer exists")
                await counts.start(session, t, w, None)
            case "approve_return":
                from app.modules.returns import service as returns

                rr = await returns.get_return(session, t, uuid.UUID(action["return_id"]))
                await returns.approve(session, t, rr, company=company)
            case "retry_fulfillment":
                from app.modules.orders import service as orders

                order = await orders.get_order(session, t, uuid.UUID(action["order_id"]))
                await orders.retry_fulfillment(session, t, order)
            case "vehicle_in_shop":
                v = await fleet.get_vehicle(session, t, uuid.UUID(action["vehicle_id"]))
                current = (await fleet.vehicle_stats(session, t, [v.id]))[v.id].current
                if current is not None and current.status in fleet.MOVING:
                    raise DomainError(
                        f"{v.code} is on the road with {current.number}; approve this once "
                        "that load is delivered"
                    )
                await fleet.update_vehicle(session, t, v, {"status": VehicleStatus.IN_SHOP})
            case "resequence_route":
                await _resequence_route(session, t, action)
            case "rebook_delivery":
                shipment = await shipments.get_shipment(
                    session, t, uuid.UUID(action["shipment_id"])
                )
                if shipment.status != ShipmentStatus.FAILED:
                    raise DomainError(f"{shipment.number} is {shipment.status} now")
                await shipments.rebook(
                    session,
                    t,
                    shipment,
                    datetime.fromisoformat(action["window_start"]),
                    datetime.fromisoformat(action["window_end"]),
                    action.get("when") or action["window_start"],
                )
            case _:
                pass  # information only: approving acknowledges it
    except (DomainError, NotFound) as exc:
        await session.rollback()
        s = await get_suggestion(session, t, sid)
        _resolve(s, SuggestionStatus.FAILED, by, str(exc))
        await session.commit()
        raise
    _resolve(s, SuggestionStatus.APPROVED, by)
    s.automatic = automatic
    record_event(
        session,
        t,
        "agent_suggestion.approved",
        str(s.id),
        {
            "agent": s.agent,
            "kind": s.kind,
            "title": s.title,
            "ref": s.ref,
            **({"automatic": True, "level": s.level} if automatic else {}),
        },
    )
    await session.commit()
    return s


async def _resequence_route(session: AsyncSession, t: uuid.UUID, action: dict[str, Any]) -> None:
    """Applies the proposed stop order the way the planner's Apply does, if the plan is still
    as it was when the agent looked at it."""
    plan = await routeplans.get_plan(session, t, uuid.UUID(action["plan_id"]))
    if plan.status not in (PlanStatus.DRAFT, PlanStatus.SCHEDULED):
        raise DomainError(f"{plan.code} is {plan.status}; its stops can't be re-ordered now")
    depart = routeplans.clock(routeplans.minutes(plan.depart_time))
    if [str(s.id) for s in plan.stops] != action["from_order"] or depart != action["depart"]:
        raise DomainError(
            f"{plan.code} has changed since this was proposed; the next run looks at it again"
        )
    plan.suggested_order = list(action["order"])
    await routeplans.apply_suggestion(session, t, plan)


class ReasonRequired(DomainError):
    code = "dismiss_reason_required"


async def dismiss(
    session: AsyncSession, t: uuid.UUID, s: AgentSuggestion, *, by: str, reason: str = ""
):
    if s.status != SuggestionStatus.OPEN:
        raise DomainError(f"This suggestion is already {s.status}")
    reason = reason.strip()
    if not reason and (await agents.get_settings_row(session, t)).require_dismiss_reason:
        raise ReasonRequired("Your workspace asks for a reason when dismissing a suggestion")
    _resolve(s, SuggestionStatus.DISMISSED, by)
    s.dismiss_reason = reason[:500]
    record_event(
        session,
        t,
        "agent_suggestion.dismissed",
        str(s.id),
        {
            "agent": s.agent,
            "kind": s.kind,
            "title": s.title,
            "ref": s.ref,
            **({"reason": reason[:500]} if reason else {}),
        },
    )
    await session.commit()
    return s


# ---------------------------------------------------------------- autonomy policy


async def set_paused(session: AsyncSession, t: uuid.UUID, paused: bool, *, by: str) -> AISettings:
    """The master switch: while paused, neither the worker nor Run now runs any agent."""
    row = await agents.get_settings_row(session, t)
    if row.paused != paused:
        row.paused = paused
        row.paused_by = by[:120] if paused else ""
        row.paused_at = utcnow() if paused else None
        record_event(
            session, t, "agents.paused" if paused else "agents.resumed", str(row.id), {"by": by}
        )
    await session.commit()
    return row


async def update_policy(
    session: AsyncSession,
    t: uuid.UUID,
    *,
    default_level: str,
    capability_max: dict[str, str],
    approvers: dict[str, dict[str, str | None]],
    require_dismiss_reason: bool,
    explain_recommendations: bool,
    paused: bool,
    member_ids: set[str],
    by: str,
) -> AISettings:
    row = await agents.get_settings_row(session, t)
    if default_level not in policy.LEVELS:
        raise DomainError("Unknown autonomy level")
    maxes: dict[str, str] = {}
    for kind, level in capability_max.items():
        cap = policy.CAPABILITIES.get(kind)
        if cap is None or level not in policy.LEVELS:
            raise DomainError(f"Unknown capability or level: {kind} {level}")
        if policy.rank(level) > policy.rank(cap["hard_max"]):
            raise DomainError(f"{cap['label']} can't be set above {cap['hard_max']}")
        maxes[kind] = level
    routing: dict[str, dict[str, str]] = {}
    for area, conf in approvers.items():
        if area not in policy.AREAS:
            raise DomainError(f"Unknown approval area: {area}")
        ids = {k: str(v) for k, v in conf.items() if k in ("user_id", "backup_id") and v}
        if any(v not in member_ids for v in ids.values()):
            raise DomainError("Approvers must be members of this workspace who aren't read-only")
        if ids.get("backup_id") and not ids.get("user_id"):
            ids = {"user_id": ids["backup_id"]}
        if ids.get("backup_id") == ids.get("user_id"):
            ids.pop("backup_id", None)
        if ids:
            routing[area] = ids
    row.default_level = default_level
    row.capability_max = maxes
    row.approvers = routing
    row.require_dismiss_reason = require_dismiss_reason
    row.explain_recommendations = explain_recommendations
    record_event(
        session,
        t,
        "ai_policy.updated",
        str(row.id),
        {
            "default_level": default_level,
            "capability_max": maxes,
            "require_dismiss_reason": require_dismiss_reason,
            "explain_recommendations": explain_recommendations,
            "by": by,
        },
    )
    await session.commit()
    return await set_paused(session, t, paused, by=by)


async def update_agent(
    session: AsyncSession,
    t: uuid.UUID,
    agent: str,
    *,
    enabled: bool,
    levels: dict[str, str],
    guardrails: dict[str, dict[str, Any]],
    by: str,
    engine: str | None = None,
) -> AISettings:
    """An agent's on/off switch, engine (default / rules / llm; None keeps it), capability
    levels (never above the workspace maximum) and guardrails."""
    if engine is not None and engine not in ("default", "rules", "llm"):
        raise DomainError(f"Unknown engine: {engine}")
    row = await agents.get_settings_row(session, t)
    kinds = policy.kinds_for(agent)
    clean_levels: dict[str, str] = {}
    for kind, level in levels.items():
        if kind not in kinds or level not in policy.LEVELS:
            raise DomainError(f"Unknown capability or level: {kind} {level}")
        if policy.rank(level) > policy.rank(policy.org_max(row, kind)):
            raise DomainError(
                f"{policy.CAPABILITIES[kind]['label']}: {level.replace('_', ' ')} isn't allowed "
                "by your workspace policy"
            )
        clean_levels[kind] = level
    clean_guardrails: dict[str, dict[str, Any]] = {}
    for key, conf in guardrails.items():
        try:
            value = policy.validate_guardrail(agent, key, conf.get("value"))
        except ValueError as exc:
            raise DomainError(str(exc)) from exc
        clean_guardrails[key] = {"enabled": bool(conf.get("enabled")), "value": value}
    conf = agents.agent_config(row, agent)
    row.agents = {
        **(row.agents or {}),
        agent: {
            **conf,
            "enabled": enabled,
            **({"engine": engine} if engine is not None else {}),
            "levels": clean_levels,
            "guardrails": {**(conf.get("guardrails") or {}), **clean_guardrails},
        },
    }
    record_event(
        session,
        t,
        "agent_settings.updated",
        agent,
        {
            "agent": agent,
            "name": agents.AGENTS[agent]["label"],
            "enabled": enabled,
            "engine": engine,
            "levels": clean_levels,
            "guardrails": clean_guardrails,
            "by": by,
        },
    )
    await session.commit()
    return row
