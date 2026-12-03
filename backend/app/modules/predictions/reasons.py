"""Why a shipment is at risk, in words a dispatcher can act on.

Two kinds of reason:

  now      what is happening to this load: a sensor reading outside its range, a problem
           someone reported, or an ETA already past the window
  history  what the company's own delivered shipments say about loads like this one: for its
           delivery window length, lane, pickup time of day, equipment and customer, how often
           such deliveries were late against the overall late rate

History reasons are facts about past deliveries, not the model's inner workings (a boosted tree
has no honest one-line explanation); they show only where a group is clearly worse than usual
and has enough deliveries behind it.
"""

import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import tzinfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.predictions import features as F
from app.modules.shipments.models import Shipment

MIN_GROUP = 8  # deliveries a history reason needs behind it
MIN_RATIO = 1.5  # and how much worse than the overall late rate it must be
MIN_POINTS = 0.08  # (and by at least 8 percentage points)
MAX_REASONS = 3


@dataclass
class Reason:
    kind: str  # now | history
    text: str
    late_pct: float | None = None  # history: share of such deliveries that were late
    deliveries: int | None = None


def _window(s: Shipment) -> str:
    minutes = (s.delivery_window_end - s.delivery_window_start).total_seconds() / 60
    if minutes <= 30:
        return "a delivery window of 30 minutes or less"
    if minutes <= 60:
        return "a one-hour delivery window"
    return ""  # wider windows are never the reason


def _daypart(s: Shipment, zone: tzinfo) -> str:
    hour = s.pickup_window_start.astimezone(zone).hour
    return "afternoon pickups (2 PM or later)" if hour >= 14 else ""


def _lane(s: Shipment) -> str:
    return f"the {s.origin_city} → {s.destination_city} lane"


def _equipment(s: Shipment) -> str:
    return f"{s.equipment} loads" if s.equipment else ""


GROUPS: list[tuple[str, Callable]] = [
    ("window", lambda s, z: _window(s)),
    ("lane", lambda s, z: _lane(s)),
    ("pickup", _daypart),
    ("equipment", lambda s, z: _equipment(s)),
]


async def reasons(
    session: AsyncSession, t: uuid.UUID, s: Shipment, zone: tzinfo, customer: str = ""
) -> tuple[list[Reason], float | None, int]:
    """(reasons, the overall late rate, deliveries looked at)."""
    out: list[Reason] = []
    if s.risk_source == "sensor":
        out.append(Reason("now", "A sensor read outside the shipment's temperature range"))
    if s.risk_source == "exception":
        from app.modules.insights.models import ReportedException

        last = await session.scalar(
            select(ReportedException)
            .where(
                ReportedException.tenant_id == t,
                ReportedException.shipment_id == s.id,
                ReportedException.status == "open",
            )
            .order_by(ReportedException.created_at.desc())
            .limit(1)
        )
        what = f" ({last.type}: {last.description[:120]})" if last else ""
        out.append(Reason("now", f"A problem was reported{what}"))
    if s.delay_minutes and s.delay_minutes > 0:
        out.append(
            Reason("now", f"The current ETA is {s.delay_minutes} min after the delivery window")
        )

    history = [e for e in await F.history(session, t) if e.shipment.id != s.id]
    if not history:
        return out, None, 0
    overall = sum(e.late for e in history) / len(history)
    found: list[Reason] = []
    groups = [*GROUPS]
    if customer:
        mine = f"loads for {customer}"
        groups.append(("customer", lambda x, z: mine if x.customer_id == s.customer_id else ""))
    for _, label_of in groups:
        label = label_of(s, zone)
        if not label:
            continue
        same = [e for e in history if label_of(e.shipment, zone) == label]
        if len(same) < MIN_GROUP:
            continue
        rate = sum(e.late for e in same) / len(same)
        if rate >= overall * MIN_RATIO and rate - overall >= MIN_POINTS:
            found.append(
                Reason(
                    "history",
                    f"{label[0].upper()}{label[1:]}: {round(rate * 100)}% of {len(same)} such "
                    f"deliveries were late (usually {round(overall * 100)}%)",
                    late_pct=round(rate * 100, 1),
                    deliveries=len(same),
                )
            )
    found.sort(key=lambda r: -(r.late_pct or 0))
    return out + found[:MAX_REASONS], round(overall * 100, 1), len(history)
