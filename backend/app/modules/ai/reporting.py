"""What the agents did: decisions, per-day counts and the activity log, from the suggestions.

A suggestion "needed no person" when it was information only (no action) or the agent approved
it itself (autonomous). Everything else needed, or still needs, a person's decision.
"""

import uuid
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.modules.ai.models import AgentSuggestion, SuggestionStatus

DECISIONS = ["automatic", "approved", "dismissed", "waiting", "expired", "failed"]


def zone(tz: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(tz or "UTC")
    except (ZoneInfoNotFoundError, ValueError, OSError):
        return ZoneInfo("UTC")


def day_start(z: ZoneInfo, now: datetime | None = None) -> datetime:
    """Midnight today in `z`, as an aware datetime."""
    local = (now or utcnow()).astimezone(z)
    return local.replace(hour=0, minute=0, second=0, microsecond=0)


def local_day(dt: datetime, z: ZoneInfo) -> date:
    return dt.astimezone(z).date()


def no_person(s: AgentSuggestion) -> bool:
    return bool(s.automatic) or not s.action


def decision(s: AgentSuggestion) -> str:
    if s.status == SuggestionStatus.OPEN:
        return "waiting" if s.action else "automatic"
    if s.status == SuggestionStatus.APPROVED:
        return "automatic" if s.automatic else "approved"
    return str(s.status)


def decision_text(s: AgentSuggestion, waiting_for: str = "") -> str:
    d = decision(s)
    if d == "automatic":
        return "Auto · policy" if s.automatic else "Info only · no approval needed"
    if d == "approved":
        verb = "Approved" if s.action else "Acknowledged"
        return f"{verb} by {s.resolved_by or 'someone'}"
    if d == "dismissed":
        text = f"Dismissed by {s.resolved_by or 'someone'}"
        return f"{text} · {s.dismiss_reason}" if s.dismiss_reason else text
    if d == "waiting":
        return f"Waiting for {waiting_for}" if waiting_for else "Waiting for approval"
    if d == "expired":
        return "Resolved on its own"
    return f"Failed · {s.note}" if s.note else "Failed"


async def recent(
    session: AsyncSession, t: uuid.UUID, since: datetime, agent: str | None = None
) -> list[AgentSuggestion]:
    """Suggestions created since `since`, plus every open one."""
    stmt = select(AgentSuggestion).where(
        AgentSuggestion.tenant_id == t,
        or_(
            AgentSuggestion.created_at >= since,
            AgentSuggestion.status == SuggestionStatus.OPEN,
        ),
    )
    if agent:
        stmt = stmt.where(AgentSuggestion.agent == agent)
    return list(await session.scalars(stmt.order_by(AgentSuggestion.created_at.desc())))


def after(dt: datetime | None, since: datetime) -> bool:
    return dt is not None and dt >= since


def per_day(
    items: list[AgentSuggestion], z: ZoneInfo, days: int = 30
) -> list[tuple[date, int, int]]:
    """(day, automatic, needed approval) for the last `days` days, oldest first."""
    today = day_start(z).date()
    first = today - timedelta(days=days - 1)
    counts = {first + timedelta(days=i): [0, 0] for i in range(days)}
    for s in items:
        d = local_day(s.created_at, z)
        if d in counts:
            counts[d][0 if no_person(s) else 1] += 1
    return [(d, a, n) for d, (a, n) in counts.items()]


def matches(s: AgentSuggestion, q: str) -> bool:
    q = q.lower()
    return q in s.title.lower() or q in (s.ref or "").lower()
