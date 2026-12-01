"""AI settings changes and acting on suggestions."""

import time
import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crypto import seal_json
from app.core.db import utcnow
from app.core.email import EmailMessage, get_email_sender
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.modules.ai import agents, providers
from app.modules.ai.models import AgentSuggestion, AISettings, Engine, SuggestionStatus
from app.modules.ai.providers import LLMConfig, LLMError
from app.modules.crm.models import Contact
from app.modules.fleet import service as fleet
from app.modules.fleet.models import VehicleStatus
from app.modules.inbox import service as inbox
from app.modules.shipments import service as shipments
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
    merged = agents.default_agents()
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
) -> AgentSuggestion:
    """Does what the suggestion proposes. If that fails, the suggestion is kept as failed with
    the reason, and the error is raised."""
    if s.status != SuggestionStatus.OPEN:
        raise DomainError(f"This suggestion is already {s.status}")
    action = s.action or {}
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
                    author=agents.AGENTS["customer"]["label"],
                    author_kind="agent",
                    approved_by=by,
                )
                record_event(
                    session,
                    t,
                    "customer.emailed",
                    action["customer_id"],
                    {"contact": str(contact.id), "by_agent": "customer"},
                )
            case "vehicle_in_shop":
                v = await fleet.get_vehicle(session, t, uuid.UUID(action["vehicle_id"]))
                current = (await fleet.vehicle_stats(session, t, [v.id]))[v.id].current
                if current is not None and current.status in fleet.MOVING:
                    raise DomainError(
                        f"{v.code} is on the road with {current.number}; approve this once "
                        "that load is delivered"
                    )
                await fleet.update_vehicle(session, t, v, {"status": VehicleStatus.IN_SHOP})
            case _:
                pass  # information only: approving acknowledges it
    except (DomainError, NotFound) as exc:
        await session.rollback()
        s = await get_suggestion(session, t, s.id)
        _resolve(s, SuggestionStatus.FAILED, by, str(exc))
        await session.commit()
        raise
    _resolve(s, SuggestionStatus.APPROVED, by)
    record_event(
        session,
        t,
        "agent_suggestion.approved",
        str(s.id),
        {"agent": s.agent, "kind": s.kind, "title": s.title, "ref": s.ref},
    )
    await session.commit()
    return s


async def dismiss(session: AsyncSession, t: uuid.UUID, s: AgentSuggestion, *, by: str):
    if s.status != SuggestionStatus.OPEN:
        raise DomainError(f"This suggestion is already {s.status}")
    _resolve(s, SuggestionStatus.DISMISSED, by)
    record_event(
        session,
        t,
        "agent_suggestion.dismissed",
        str(s.id),
        {"agent": s.agent, "kind": s.kind, "title": s.title, "ref": s.ref},
    )
    await session.commit()
    return s
