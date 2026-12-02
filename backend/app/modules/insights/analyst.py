"""The Operations analyst on the analytics page: one question answered from the delivery data.

The default insight is written by rules (no LLM call on page load): the period's worst on-time
day and what the late loads have in common (their lanes). A follow-up question goes to the
company's LLM when one is set up in Settings > AI, given only these facts; otherwise the rules
answer with the same facts. Nothing here is invented: every number comes from the deliveries.
"""

import uuid
from collections import Counter
from datetime import date, datetime, timedelta

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session
from app.modules.shipments.models import Shipment
from app.modules.shipments.models import ShipmentStatus as S

router = APIRouter(prefix="/v1/analytics", tags=["insights"])
TARGET = 0.95

SYSTEM = (
    "You are the operations analyst for {company}, a trucking and delivery company. Answer the "
    "question in at most 90 words of plain text, using only the facts given. If the facts "
    "don't answer it, say what they do show and what data is missing. No markdown, no lists."
)


class Contributor(BaseModel):
    label: str
    count: int
    share: float  # of the late loads


class InsightOut(BaseModel):
    question: str
    answer: str
    contributors_label: str
    contributors: list[Contributor]
    basis: str
    engine: str  # rules | llm | rules_fallback
    model: str = ""
    note: str = ""


class AskIn(BaseModel):
    question: str = Field(min_length=3, max_length=500)
    days: int = Field(default=30, ge=7, le=90)
    # Ask about one shipment: the answer comes from that load's record instead.
    shipment_id: uuid.UUID | None = None
    tz: str = Field(default="UTC", max_length=64)


async def _shipment_facts(session: AsyncSession, t: uuid.UUID, sid: uuid.UUID, tz: str):
    """(facts text for the LLM, plain answer, basis) for one shipment, from its own record."""
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

    from app.modules.ai.models import AgentSuggestion, SuggestionStatus
    from app.modules.crm.models import Customer
    from app.modules.shipments.models import ShipmentEvent

    try:
        zone = ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        zone = ZoneInfo("UTC")
    s = await session.scalar(select(Shipment).where(Shipment.tenant_id == t, Shipment.id == sid))
    if s is None:
        return None
    clock = lambda dt: dt.astimezone(zone).strftime("%I:%M %p").lstrip("0")  # noqa: E731
    customer = await session.get(Customer, s.customer_id)
    events = list(
        await session.scalars(
            select(ShipmentEvent)
            .where(ShipmentEvent.shipment_id == s.id)
            .order_by(ShipmentEvent.occurred_at.desc())
            .limit(4)
        )
    )
    proposals = list(
        await session.scalars(
            select(AgentSuggestion).where(
                AgentSuggestion.tenant_id == t,
                AgentSuggestion.ref == s.number,
                AgentSuggestion.status == SuggestionStatus.OPEN,
            )
        )
    )
    window = f"{clock(s.delivery_window_start)} to {clock(s.delivery_window_end)}"
    lane = f"{s.origin_city} to {s.destination_city}"
    who = customer.name if customer else "the customer"
    facts = [
        f"Shipment {s.number} for {who}, {lane}, status {s.status}, risk {s.risk_level}.",
        f"Delivery window {window}; ETA {clock(s.eta) if s.eta else 'unknown'}; "
        f"{s.delay_minutes} min behind plan.",
        f"Route: {s.route_label or 'not recorded'}. Driver: {s.driver_name or 'none'}. "
        f"Note: {s.status_note or 'none'}.",
        *[f"Event {clock(e.occurred_at)}: {e.description or e.status}" for e in events],
        *[f"Open agent proposal: {p.title} ({p.impact})" for p in proposals],
    ]
    if s.status == "failed":
        answer = f"{s.number} ({lane}, {who}) failed" + (
            f": {s.status_note.lower()}." if s.status_note else "; no reason was recorded."
        )
    elif s.delay_minutes > 0:
        answer = (
            f"{s.number} ({lane}, {who}) is {s.delay_minutes} min behind plan"
            + (f" on {s.route_label}" if s.route_label else "")
            + (f", now due {clock(s.eta)} against a {window} window." if s.eta else ".")
            + (
                f" Recorded reason: {s.status_note.lower()}."
                if s.status_note
                else " No reason is recorded, and there is no traffic or GPS feed to say why."
            )
        )
    else:
        late = s.eta and s.eta > s.delivery_window_end
        answer = (
            f"{s.number} ({lane}, {who}) is "
            + ("expected after its window" if late else "on track")
            + (f": ETA {clock(s.eta)}, window {window}." if s.eta else f", window {window}.")
            + (f" Risk is {s.risk_level}." if s.risk_level != "low" else "")
        )
    if events:
        last = events[0]
        what = (last.description or str(last.status)).replace("_", " ")
        answer += f" Latest: {what} at {clock(last.occurred_at)}."
    if proposals:
        answer += f" Open proposal: {proposals[0].title}."
    basis = f"From {s.number}'s record, its last {len(events)} events and open agent proposals"
    return "\n".join(facts), answer, basis


class _Facts:
    def __init__(self, delivered: list[Shipment], failed: list[Shipment], days: int, end: date):
        self.days, self.end = days, end
        self.delivered, self.failed = delivered, failed
        self.late = [s for s in delivered if s.delay_minutes > 0]
        bad = self.late + failed
        self.lanes = Counter(f"{s.origin_city} → {s.destination_city}" for s in bad)
        self.drivers = Counter(s.driver_name for s in bad if s.driver_name)
        per_day: dict[date, list[Shipment]] = {}
        for s in delivered:
            per_day.setdefault(s.delivery_window_start.date(), []).append(s)
        self.worst: tuple[date, float, int, int] | None = None
        for d, ss in per_day.items():
            n_late = sum(s.delay_minutes > 0 for s in ss)
            rate = 1 - n_late / len(ss)
            if n_late and (self.worst is None or rate < self.worst[1]):
                self.worst = (d, rate, n_late, len(ss))

    @property
    def rate(self) -> float | None:
        if not self.delivered:
            return None
        return 1 - len(self.late) / len(self.delivered)

    def contributors(self) -> list[Contributor]:
        total = len(self.late) + len(self.failed)
        if not total:
            return []
        top = self.lanes.most_common(3)
        out = [Contributor(label=lane, count=n, share=round(n / total, 3)) for lane, n in top]
        rest = total - sum(n for _, n in top)
        if rest:
            out.append(Contributor(label="Other lanes", count=rest, share=round(rest / total, 3)))
        return out

    def text(self) -> str:
        """The facts as plain lines, for the LLM prompt."""
        lines = [
            f"Period: last {self.days} days to {self.end.isoformat()}.",
            f"Deliveries: {len(self.delivered)}; late: {len(self.late)}; failed: "
            f"{len(self.failed)}; on-time rate: "
            + (f"{self.rate:.1%}" if self.rate is not None else "n/a")
            + f" (target {TARGET:.0%}).",
        ]
        if self.worst:
            d, rate, n, total = self.worst
            lines.append(f"Worst day: {d:%a %d %b}, {rate:.1%} on time ({n} of {total} late).")
        if self.lanes:
            lines.append(
                "Late or failed loads by lane: "
                + "; ".join(f"{k}: {v}" for k, v in self.lanes.most_common(6))
                + "."
            )
        if self.drivers:
            lines.append(
                "Late or failed loads by driver: "
                + "; ".join(f"{k}: {v}" for k, v in self.drivers.most_common(6))
                + "."
            )
        avg = [s.delay_minutes for s in self.late]
        if avg:
            lines.append(f"Average lateness of late loads: {sum(avg) / len(avg):.0f} min.")
        return "\n".join(lines)

    def summary(self) -> str:
        if not self.delivered:
            return f"No deliveries in the last {self.days} days yet, so there's nothing to explain."
        parts = []
        if self.worst:
            d, rate, n, total = self.worst
            parts.append(
                f"On-time fell to {rate:.1%} on {d:%a} {d.day} {d:%b}: {n} of {total} deliveries "
                "were late."
            )
        bad = len(self.late) + len(self.failed)
        if bad and self.lanes:
            lane, n = self.lanes.most_common(1)[0]
            parts.append(
                f"Over the {self.days} days, {n} of {bad} late or failed loads were on {lane}."
            )
        if self.drivers:
            who, n = self.drivers.most_common(1)[0]
            if n > 1:
                parts.append(f"{who} had the most of them ({n}).")
        if not bad:
            parts.append(f"All {len(self.delivered)} deliveries were on time.")
        return " ".join(parts)


async def _facts(session: AsyncSession, t: uuid.UUID, days: int) -> _Facts:
    now = utcnow()
    end = now.date()
    start = end - timedelta(days=days - 1)
    rows = list(
        await session.scalars(
            select(Shipment).where(
                Shipment.tenant_id == t,
                Shipment.status.in_([S.DELIVERED, S.FAILED]),
                Shipment.delivery_window_start
                >= datetime.combine(start, datetime.min.time(), now.tzinfo),
            )
        )
    )
    return _Facts(
        [s for s in rows if s.status == S.DELIVERED],
        [s for s in rows if s.status == S.FAILED],
        days,
        end,
    )


def _out(f: _Facts, question: str, answer: str, engine: str, model: str = "", note: str = ""):
    bad = len(f.late) + len(f.failed)
    return InsightOut(
        question=question,
        answer=answer,
        contributors_label=f"{bad} late or failed load{'s' if bad != 1 else ''} · by lane",
        contributors=f.contributors(),
        basis=f"Based on {len(f.delivered) + len(f.failed):,} deliveries in the last {f.days} days",
        engine=engine,
        model=model,
        note=note,
    )


@router.get("/insight", response_model=InsightOut)
async def insight(
    days: int = Query(default=30, ge=7, le=90),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    f = await _facts(session, tenant.tenant_id, days)
    question = (
        f"Why did on-time drop on {f.worst[0]:%b} {f.worst[0].day}?"
        if f.worst and f.worst[1] < TARGET
        else f"How did on-time go over the last {days} days?"
    )
    return _out(f, question, f.summary(), "rules")


@router.post("/ask", response_model=InsightOut)
async def ask(
    body: AskIn,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    from app.modules.ai import agents, providers
    from app.modules.ai.models import Engine
    from app.modules.workspace.service import get_profile

    t = tenant.tenant_id
    if body.shipment_id:
        one = await _shipment_facts(session, t, body.shipment_id, body.tz)
        if one is None:
            from app.core.errors import NotFound

            raise NotFound("Shipment not found")
        return await _answer_one(session, t, body.question, *one)
    f = await _facts(session, t, body.days)
    row = await agents.get_settings_row(session, t)
    if agents.effective_engine(row, "briefing") != Engine.LLM:
        await session.commit()
        return _out(
            f,
            body.question,
            f.summary(),
            "rules",
            note="Answered from the delivery figures. Set up an LLM in Settings › AI to ask "
            "free-form questions.",
        )
    why_not = agents.llm_ready(row)
    if not why_not and agents.calls_this_month(row) >= row.monthly_call_limit:
        why_not = f"monthly limit of {row.monthly_call_limit} LLM calls reached"
    if why_not:
        await session.commit()
        return _out(f, body.question, f.summary(), "rules_fallback", note=f"Rules used: {why_not}")
    company = (await get_profile(session, t)).legal_name or "the company"
    try:
        reply = await providers.complete(
            agents.llm_config(row),
            SYSTEM.format(company=company),
            f"Facts:\n{f.text()}\n\nQuestion: {body.question}",
        )
    except providers.LLMError as exc:
        row.last_error = exc.message[:500]
        await session.commit()
        return _out(
            f, body.question, f.summary(), "rules_fallback", note=f"Rules used: {exc.message}"
        )
    agents.record_usage(row, reply)
    await session.commit()
    return _out(f, body.question, reply.text.strip()[:1200], "llm", model=row.model)


async def _answer_one(
    session: AsyncSession, t: uuid.UUID, question: str, facts: str, answer: str, basis: str
) -> InsightOut:
    """A question about one shipment: the LLM when set up (given only these facts), else rules."""
    from app.modules.ai import agents, providers
    from app.modules.ai.models import Engine
    from app.modules.workspace.service import get_profile

    def out(text: str, engine: str, model: str = "", note: str = "") -> InsightOut:
        return InsightOut(
            question=question,
            answer=text,
            contributors_label="",
            contributors=[],
            basis=basis,
            engine=engine,
            model=model,
            note=note,
        )

    row = await agents.get_settings_row(session, t)
    if agents.effective_engine(row, "briefing") != Engine.LLM:
        await session.commit()
        return out(answer, "rules")
    why_not = agents.llm_ready(row)
    if not why_not and agents.calls_this_month(row) >= row.monthly_call_limit:
        why_not = f"monthly limit of {row.monthly_call_limit} LLM calls reached"
    if why_not:
        await session.commit()
        return out(answer, "rules_fallback", note=f"Rules used: {why_not}")
    company = (await get_profile(session, t)).legal_name or "the company"
    try:
        reply = await providers.complete(
            agents.llm_config(row),
            SYSTEM.format(company=company),
            f"Facts:\n{facts}\n\nQuestion: {question}",
        )
    except providers.LLMError as exc:
        row.last_error = exc.message[:500]
        await session.commit()
        return out(answer, "rules_fallback", note=f"Rules used: {exc.message}")
    agents.record_usage(row, reply)
    await session.commit()
    return out(reply.text.strip()[:1200], "llm", model=row.model)
