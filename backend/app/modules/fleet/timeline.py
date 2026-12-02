"""The dispatch timeline: each driver's loads for one day, from real shipments.

A load's bar runs from its pickup window opening to its delivery: the ETA while it's open (or
the delivery window's end when there's no ETA), the ETA it was delivered at once it's done.
Hours are local to the viewer's time zone, measured from midnight of the requested day, so
a load that started yesterday has a negative start and the client clips it.
"""

import uuid
from datetime import date, datetime, time, timedelta
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session
from app.modules.ai.models import AgentSuggestion, SuggestionStatus
from app.modules.crm.models import Customer
from app.modules.fleet import service
from app.modules.fleet.models import Vehicle
from app.modules.shipments.models import Shipment
from app.modules.shipments.models import ShipmentStatus as S
from app.modules.workspace.models import CompanyProfile

router = APIRouter(prefix="/v1/dispatch", tags=["fleet"])

Tone = Literal["done", "active", "late", "planned", "problem"]
MOVING = {S.PICKED_UP, S.IN_TRANSIT, S.OUT_FOR_DELIVERY}


class TimelineBlock(BaseModel):
    shipment_id: uuid.UUID
    number: str
    customer: str
    lane: str
    status: S
    tone: Tone
    start: float  # local hours from midnight of the day
    end: float
    delay_minutes: int


class TimelineSuggestion(BaseModel):
    suggestion_id: uuid.UUID
    shipment_id: uuid.UUID
    number: str
    title: str
    start: float
    end: float


class TimelineRow(BaseModel):
    driver_id: uuid.UUID
    name: str
    code: str
    status: str  # driving | onboarding | assigned | available | on_break | off_duty
    vehicle: str
    blocks: list[TimelineBlock]
    suggestions: list[TimelineSuggestion]
    late_minutes: int  # worst delay among today's open loads


class DispatchTimeline(BaseModel):
    day: date
    time_zone: str
    start_hour: int
    end_hour: int
    now_hour: float | None  # set when the day is today
    rows: list[TimelineRow]
    unassigned: list[TimelineBlock]


def _zone(name: str | None, profile: CompanyProfile | None) -> ZoneInfo:
    for candidate in (name, profile.time_zone if profile else None, "UTC"):
        if candidate:
            try:
                return ZoneInfo(candidate)
            except (ZoneInfoNotFoundError, ValueError, OSError):
                continue
    return ZoneInfo("UTC")


def _tone(s: Shipment, now: datetime) -> Tone:
    if s.status == S.DELIVERED:
        return "done"
    if s.status == S.FAILED:
        return "problem"
    if s.status in MOVING:
        return "late" if s.delay_minutes > 0 else "active"
    if s.pickup_window_end < now:  # still not picked up after its window closed
        return "late"
    return "planned"


@router.get("/timeline", response_model=DispatchTimeline)
async def dispatch_timeline(
    day: date | None = Query(default=None, description="Defaults to today in `tz`"),
    tz: str | None = Query(default=None, max_length=60, description="IANA zone of the viewer"),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> DispatchTimeline:
    t = tenant.tenant_id
    profile = await session.scalar(select(CompanyProfile).where(CompanyProfile.tenant_id == t))
    zone = _zone(tz, profile)
    now = utcnow()
    the_day = day or now.astimezone(zone).date()
    midnight = datetime.combine(the_day, time(0), tzinfo=zone)
    day_start, day_end = midnight, midnight + timedelta(days=1)

    def hours(at: datetime) -> float:
        return round((at - midnight).total_seconds() / 3600, 3)

    def finish(s: Shipment) -> datetime:
        if s.status == S.DELIVERED or s.eta:
            return max(s.eta or s.delivery_window_end, s.pickup_window_start)
        return s.delivery_window_end

    rows_q = await session.scalars(
        select(Shipment).where(
            Shipment.tenant_id == t,
            Shipment.status.not_in([S.CANCELLED, S.DRAFT]),
            Shipment.pickup_window_start < day_end,
            # Coarse pre-filter; the exact overlap uses the ETA below.
            Shipment.delivery_window_end >= day_start - timedelta(days=2),
        )
    )
    loads = [s for s in rows_q if finish(s) >= day_start]
    loads.sort(key=lambda s: s.pickup_window_start)
    result = await session.execute(
        select(Customer.id, Customer.name).where(
            Customer.tenant_id == t, Customer.id.in_({s.customer_id for s in loads})
        )
    )
    names: dict[uuid.UUID, str] = {cid: name for cid, name in result}

    def block(s: Shipment) -> TimelineBlock:
        return TimelineBlock(
            shipment_id=s.id,
            number=s.number,
            customer=names.get(s.customer_id, ""),
            lane=f"{s.origin_city} → {s.destination_city}",
            status=s.status,
            tone=_tone(s, now),
            start=hours(s.pickup_window_start),
            end=max(hours(finish(s)), hours(s.pickup_window_start) + 0.25),
            delay_minutes=s.delay_minutes,
        )

    drivers = await service.list_drivers(session, t)
    stats = await service.driver_stats(session, t, [d.id for d in drivers])
    vehicles = {
        v.id: v for v in await session.scalars(select(Vehicle).where(Vehicle.tenant_id == t))
    }
    by_driver: dict[uuid.UUID, list[Shipment]] = {}
    unassigned: list[Shipment] = []
    for s in loads:
        if s.driver_id:
            by_driver.setdefault(s.driver_id, []).append(s)
        elif s.status not in (S.DELIVERED, S.FAILED):
            unassigned.append(s)

    # Open "assign driver" suggestions from the dispatch agent, drawn on the suggested row.
    open_suggestions = await session.scalars(
        select(AgentSuggestion).where(
            AgentSuggestion.tenant_id == t,
            AgentSuggestion.status == SuggestionStatus.OPEN,
            AgentSuggestion.kind == "assign_driver",
        )
    )
    loads_by_id = {s.id: s for s in loads}
    suggested: dict[uuid.UUID, list[TimelineSuggestion]] = {}
    for sg in open_suggestions:
        try:
            sid = uuid.UUID(str(sg.action.get("shipment_id")))
            did = uuid.UUID(str(sg.action.get("driver_id")))
        except (TypeError, ValueError):
            continue
        s = loads_by_id.get(sid)
        if s is None or s.driver_id is not None:
            continue
        b = block(s)
        suggested.setdefault(did, []).append(
            TimelineSuggestion(
                suggestion_id=sg.id,
                shipment_id=s.id,
                number=s.number,
                title=sg.title,
                start=b.start,
                end=b.end,
            )
        )

    out_rows: list[TimelineRow] = []
    for d in drivers:
        mine = by_driver.get(d.id, [])
        v = vehicles.get(d.vehicle_id) if d.vehicle_id else None
        out_rows.append(
            TimelineRow(
                driver_id=d.id,
                name=d.name,
                code=d.code,
                status=service.driver_status(d, stats[d.id].current),
                vehicle=v.code if v else "",
                blocks=[block(s) for s in mine],
                suggestions=suggested.get(d.id, []),
                late_minutes=max(
                    (s.delay_minutes for s in mine if s.status not in (S.DELIVERED,)), default=0
                ),
            )
        )
    # Busy drivers first, then those with a suggestion, then the rest by name.
    rank = {"driving": 0, "assigned": 1, "available": 2, "on_break": 3, "off_duty": 4}
    out_rows.sort(
        key=lambda r: (
            0 if r.blocks else 1 if r.suggestions else 2,
            rank.get(r.status, 5),
            r.name,
        )
    )

    # Show at least 06:00–18:00, widened to fit today's loads.
    spans = [b for r in out_rows for b in r.blocks] + [block(s) for s in unassigned]
    first = min((b.start for b in spans), default=6.0)
    last = max((b.end for b in spans), default=18.0)
    start_hour = max(0, min(6, int(first)))
    end_hour = min(24, max(18, int(last) + (0 if last == int(last) else 1)))
    is_today = the_day == now.astimezone(zone).date()
    return DispatchTimeline(
        day=the_day,
        time_zone=str(zone),
        start_hour=start_hour,
        end_hour=end_hour,
        now_hour=hours(now) if is_today else None,
        rows=out_rows,
        unassigned=[block(s) for s in unassigned],
    )
