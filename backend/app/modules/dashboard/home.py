"""The home (Overview) page: everything it shows that no other endpoint already exposes.

Every number is read from stored rows. Comparisons with last week are `None` when the company
has no history that old, so the page can say so instead of showing a made-up baseline.
"""

import uuid
from collections import Counter, defaultdict
from datetime import date, datetime, time, timedelta
from typing import Literal

from pydantic import BaseModel
from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import raiseload

from app.core.db import utcnow
from app.modules.ai.agents import AGENTS
from app.modules.ai.models import AgentSuggestion, AISettings, SuggestionStatus
from app.modules.fleet.api import photo_version
from app.modules.fleet.models import Driver, Vehicle, VehicleStatus
from app.modules.fleet.service import EXPIRY_WARNING_DAYS
from app.modules.fleet.timeline import _zone
from app.modules.insights.api import collect_exceptions
from app.modules.shipments import service as shipments
from app.modules.shipments.models import RiskLevel, Shipment, ShipmentEvent
from app.modules.shipments.models import ShipmentStatus as S
from app.modules.shipments.schemas import ShipmentOut
from app.modules.shipments.service import IN_MOTION
from app.modules.shipments.state import ACTIVE_STATUSES
from app.modules.workspace.models import CompanyProfile

SERVICE_SOON_DAYS = 7
LOAD_KINDS = {"failed_delivery", "late", "at_risk", "unassigned"}


class HomeKpis(BaseModel):
    active: int
    active_last_week: int | None  # same moment, same weekday last week
    in_transit: int
    vehicles_on_road: int
    delivered_today: int
    delivered_last_week: int | None  # same weekday last week, up to the same time of day
    due_today: int
    delayed: int
    worst_delay_minutes: int
    at_risk: int
    exceptions: int
    exceptions_critical: int
    exceptions_high: int


class Cause(BaseModel):
    label: str
    kind: str
    loads: int
    share: float  # of the affected loads


class SuggestionGroup(BaseModel):
    agent: str
    agent_label: str
    kind: str
    count: int
    needs_approval: bool  # False for information-only suggestions (briefings)
    latest_title: str


class Brief(BaseModel):
    headline: str
    affected_loads: int
    active_loads: int
    causes: list[Cause]
    suggestions: list[SuggestionGroup]
    open_suggestions: int
    approvals: int
    last_run_at: datetime | None
    engine: str | None


class Featured(BaseModel):
    shipment: ShipmentOut
    flagged_by: str | None  # agent label when an open suggestion names this load
    flagged_at: datetime | None
    flag_title: str
    departed_at: datetime | None  # picked-up scan, or the pickup window when there is none
    progress: float | None  # estimated: share of the time between departure and ETA elapsed
    driver_phone: str
    vehicle_id: uuid.UUID | None
    vehicle_code: str
    vehicle_photo_version: str = ""  # set when the vehicle has an uploaded photo
    vehicle_fuel_pct: int | None
    vehicle_odometer_mi: int | None


class RoadLoad(BaseModel):
    id: uuid.UUID
    number: str
    origin_city: str
    destination_city: str
    status: S
    risk_level: RiskLevel
    delay_minutes: int
    progress: float  # estimated, 0..1
    driver_name: str


class StoppedLoad(BaseModel):
    """A failed delivery, pinned at its destination."""

    id: uuid.UUID
    number: str
    city: str
    note: str


class ComplianceItem(BaseModel):
    kind: Literal["driver", "vehicle"]
    entity_id: uuid.UUID
    name: str
    document: str  # Licence, Medical card, Registration, Insurance, DOT inspection
    due_on: date
    days_left: int  # negative: expired / overdue
    href: str


class DayOnTime(BaseModel):
    day: date
    delivered: int
    on_time: int
    rate: float | None


class DeliveriesToday(BaseModel):
    due: int
    delivered: int
    on_time: int
    rate: float | None  # on time of those delivered so far


class Attention(BaseModel):
    drivers_onboarding: int
    vehicles_service_due: int  # in service, due within 7 days or at service mileage


class DashboardHome(BaseModel):
    time_zone: str
    today: date
    generated_at: datetime
    kpis: HomeKpis
    brief: Brief
    featured: Featured | None
    on_road: list[RoadLoad]
    stopped: list[StoppedLoad]
    deliveries_today: DeliveriesToday
    on_time_7d: list[DayOnTime]
    compliance: list[ComplianceItem]
    attention: Attention


def _progress(start: datetime, end: datetime, now: datetime) -> float:
    if end <= start:
        return 1.0
    return round(min(max((now - start) / (end - start), 0.0), 1.0), 3)


def _plural(n: int, one: str, many: str | None = None) -> str:
    return f"{n} {one if n == 1 else (many or one + 's')}"


async def _active_at(session: AsyncSession, t: uuid.UUID, at: datetime) -> int | None:
    """Loads that were active at `at`, from the status history. None without history then."""
    first = await session.scalar(
        select(func.min(ShipmentEvent.occurred_at)).where(ShipmentEvent.tenant_id == t)
    )
    if first is None or first > at:
        return None
    last = (
        select(
            ShipmentEvent.shipment_id.label("sid"),
            func.max(ShipmentEvent.occurred_at).label("at"),
        )
        .where(ShipmentEvent.tenant_id == t, ShipmentEvent.occurred_at <= at)
        .group_by(ShipmentEvent.shipment_id)
        .subquery()
    )
    count = await session.scalar(
        select(func.count(func.distinct(ShipmentEvent.shipment_id)))
        .join(
            last,
            and_(
                ShipmentEvent.shipment_id == last.c.sid,
                ShipmentEvent.occurred_at == last.c.at,
            ),
        )
        .join(Shipment, Shipment.id == ShipmentEvent.shipment_id)
        .where(
            ShipmentEvent.tenant_id == t,
            ShipmentEvent.status.in_(ACTIVE_STATUSES),
            # Delivered loads carry their delivery time in `eta`.
            ~and_(Shipment.status == S.DELIVERED, Shipment.eta <= at),
            ~and_(Shipment.status == S.CANCELLED, Shipment.updated_at <= at),
        )
    )
    return int(count or 0)


async def _delivered_between(
    session: AsyncSession, t: uuid.UUID, start: datetime, end: datetime
) -> int:
    return int(
        await session.scalar(
            select(func.count()).where(
                Shipment.tenant_id == t,
                Shipment.status == S.DELIVERED,
                Shipment.eta >= start,
                Shipment.eta < end,
            )
        )
        or 0
    )


def _cause(kind: str, s: Shipment | None, title: str) -> str:
    note = (s.status_note.strip() if s else "") or ""
    if kind == "failed_delivery":
        return f"Failed delivery · {note.lower()}" if note else "Failed delivery"
    if kind == "unassigned":
        return title
    if note:
        return note[:1].upper() + note[1:]
    if kind == "late":
        return "Running behind plan"
    if s is not None:
        return f"{s.risk_level.capitalize()} risk of missing the window"
    return title


def _compliance(drivers: list[Driver], vehicles: list[Vehicle], today: date):
    out: list[ComplianceItem] = []

    def add(kind, entity_id, name, document, when, href):
        if when is None:
            return
        days = (when - today).days
        if days <= EXPIRY_WARNING_DAYS:
            out.append(
                ComplianceItem(
                    kind=kind,
                    entity_id=entity_id,
                    name=name,
                    document=document,
                    due_on=when,
                    days_left=days,
                    href=href,
                )
            )

    for d in drivers:
        href = f"/drivers/{d.id}"
        add("driver", d.id, d.name, "Licence", d.license_expires_on, href)
        add("driver", d.id, d.name, "Medical card", d.medical_expires_on, href)
    for v in vehicles:
        href = f"/vehicles/{v.id}"
        add("vehicle", v.id, v.code, "Registration", v.registration_expires_on, href)
        add("vehicle", v.id, v.code, "Insurance", v.insurance_expires_on, href)
        add("vehicle", v.id, v.code, "DOT inspection", v.inspection_due_on, href)
    out.sort(key=lambda c: (c.days_left, c.name))
    return out


async def build_home(session: AsyncSession, t: uuid.UUID, tz: str | None) -> DashboardHome:
    now = utcnow()
    profile = await session.scalar(select(CompanyProfile).where(CompanyProfile.tenant_id == t))
    zone = _zone(tz, profile)
    today = now.astimezone(zone).date()
    day_start = datetime.combine(today, time(0), tzinfo=zone)
    day_end = day_start + timedelta(days=1)
    week_ago = now - timedelta(days=7)

    # Active loads (one query), with the moving ones kept for the map.
    active_rows = list(
        await session.scalars(
            select(Shipment)
            .options(raiseload(Shipment.events))
            .where(Shipment.tenant_id == t, Shipment.status.in_(ACTIVE_STATUSES))
        )
    )
    by_number = {s.number: s for s in active_rows}
    moving = [s for s in active_rows if s.status in IN_MOTION]
    delayed = [s for s in active_rows if s.delay_minutes > 0]
    at_risk = [s for s in active_rows if s.risk_level != RiskLevel.LOW]

    picked_up: dict[uuid.UUID, datetime] = {}
    if moving:
        rows = await session.execute(
            select(ShipmentEvent.shipment_id, func.max(ShipmentEvent.occurred_at))
            .where(
                ShipmentEvent.tenant_id == t,
                ShipmentEvent.status == S.PICKED_UP,
                ShipmentEvent.shipment_id.in_([s.id for s in moving]),
            )
            .group_by(ShipmentEvent.shipment_id)
        )
        picked_up = {sid: at for sid, at in rows}

    def departed(s: Shipment) -> datetime:
        return picked_up.get(s.id) or s.pickup_window_start

    def arrives(s: Shipment) -> datetime:
        return s.eta or s.delivery_window_end

    on_road = [
        RoadLoad(
            id=s.id,
            number=s.number,
            origin_city=s.origin_city,
            destination_city=s.destination_city,
            status=s.status,
            risk_level=s.risk_level,
            delay_minutes=s.delay_minutes,
            progress=_progress(departed(s), arrives(s), now),
            driver_name=s.driver_name,
        )
        for s in sorted(moving, key=lambda s: (-s.delay_minutes, s.number))
    ]
    stopped = [
        StoppedLoad(id=s.id, number=s.number, city=s.destination_city, note=s.status_note)
        for s in active_rows
        if s.status == S.FAILED
    ]
    vehicles_on_road = len({s.vehicle_id or s.vehicle_label for s in moving} - {None, ""})

    # Deliveries: today in the viewer's zone, and the same weekday last week.
    delivered_today = await _delivered_between(session, t, day_start, day_end)
    active_last_week = await _active_at(session, t, week_ago)
    delivered_last_week = (
        await _delivered_between(session, t, day_start - timedelta(days=7), week_ago)
        if active_last_week is not None
        else None
    )
    due_rows = (
        await session.execute(
            select(Shipment.status, Shipment.delay_minutes).where(
                Shipment.tenant_id == t,
                Shipment.status.not_in([S.CANCELLED, S.DRAFT]),
                Shipment.delivery_window_end >= day_start,
                Shipment.delivery_window_end < day_end,
            )
        )
    ).all()
    due_delivered = [d for st, d in due_rows if st == S.DELIVERED]
    due_on_time = sum(1 for d in due_delivered if d == 0)
    deliveries_today = DeliveriesToday(
        due=len(due_rows),
        delivered=len(due_delivered),
        on_time=due_on_time,
        rate=round(due_on_time / len(due_delivered), 4) if due_delivered else None,
    )

    week_start = day_start - timedelta(days=6)
    series: dict[date, list[int]] = {today - timedelta(days=i): [0, 0] for i in range(6, -1, -1)}
    for eta, delay in await session.execute(
        select(Shipment.eta, Shipment.delay_minutes).where(
            Shipment.tenant_id == t,
            Shipment.status == S.DELIVERED,
            Shipment.eta >= week_start,
            Shipment.eta < day_end,
        )
    ):
        point = series.get(eta.astimezone(zone).date())
        if point is not None:
            point[0] += 1
            point[1] += int(delay == 0)
    on_time_7d = [
        DayOnTime(day=d, delivered=n, on_time=ok, rate=round(ok / n, 4) if n else None)
        for d, (n, ok) in series.items()
    ]

    # Exceptions and the brief's causes.
    ex = await collect_exceptions(session, t)
    load_items = [e for e in ex.items if e.kind in LOAD_KINDS]
    affected = {e.ref for e in load_items}
    cause_loads: dict[tuple[str, str], set[str]] = defaultdict(set)
    for e in load_items:
        cause_loads[(_cause(e.kind, by_number.get(e.ref), e.title), e.kind)].add(e.ref)
    causes = sorted(
        (
            Cause(
                label=label,
                kind=kind,
                loads=len(refs),
                share=round(len(refs) / len(affected), 4),
            )
            for (label, kind), refs in cause_loads.items()
        ),
        key=lambda c: (-c.loads, c.label),
    )[:6]
    active = len(active_rows)
    if active == 0:
        headline = "No loads are on the books right now."
    elif not affected:
        headline = f"All {_plural(active, 'active load')} are on plan."
    else:
        n = len(affected)
        rest = active - n
        headline = (
            f"{_plural(n, 'load')} may miss {'its window' if n == 1 else 'their windows'}"
            + (f"; the other {rest} {'is' if rest == 1 else 'are'} on plan." if rest > 0 else ".")
        )

    # Open agent suggestions, grouped by what they propose.
    open_sg = list(
        await session.scalars(
            select(AgentSuggestion)
            .where(AgentSuggestion.tenant_id == t, AgentSuggestion.status == SuggestionStatus.OPEN)
            .order_by(AgentSuggestion.created_at.desc())
        )
    )
    groups: dict[tuple[str, str], list[AgentSuggestion]] = defaultdict(list)
    for sg in open_sg:
        groups[(sg.agent, sg.kind)].append(sg)
    suggestion_groups = sorted(
        (
            SuggestionGroup(
                agent=agent,
                agent_label=AGENTS.get(agent, {}).get("label", agent.title()),
                kind=kind,
                count=len(items),
                needs_approval=any(bool(i.action) for i in items),
                latest_title=items[0].title,
            )
            for (agent, kind), items in groups.items()
        ),
        key=lambda g: (not g.needs_approval, -g.count, g.kind),
    )
    ai = await session.scalar(select(AISettings).where(AISettings.tenant_id == t))
    brief = Brief(
        headline=headline,
        affected_loads=len(affected),
        active_loads=active,
        causes=causes,
        suggestions=suggestion_groups,
        open_suggestions=len(open_sg),
        approvals=sum(1 for sg in open_sg if sg.action),
        last_run_at=ai.last_run_at if ai else None,
        engine=str(ai.engine) if ai else None,
    )

    # The featured load: the most urgent at-risk one, preferring one still on the road.
    ranked = sorted(
        at_risk,
        key=lambda s: (
            0 if s.risk_level == RiskLevel.HIGH else 1,
            s.eta is None,
            s.eta or now,
            s.number,
        ),
    )[:5]
    pick = next((s for s in ranked if s.status in IN_MOTION), ranked[0] if ranked else None)
    featured = None
    if pick is not None:
        flag = next((sg for sg in open_sg if sg.ref == pick.number), None)
        driver = (
            await session.scalar(
                select(Driver).where(Driver.tenant_id == t, Driver.id == pick.driver_id)
            )
            if pick.driver_id
            else None
        )
        vehicle = (
            await session.scalar(
                select(Vehicle).where(Vehicle.tenant_id == t, Vehicle.id == pick.vehicle_id)
            )
            if pick.vehicle_id
            else None
        )
        is_moving = pick.status in IN_MOTION
        await session.refresh(pick, ["events"])
        featured = Featured(
            shipment=(await shipments.to_out(session, t, [pick]))[0],
            flagged_by=AGENTS.get(flag.agent, {}).get("label", flag.agent) if flag else None,
            flagged_at=flag.created_at if flag else None,
            flag_title=flag.title if flag else "",
            departed_at=departed(pick) if is_moving else None,
            progress=_progress(departed(pick), arrives(pick), now) if is_moving else None,
            driver_phone=driver.phone if driver else "",
            vehicle_id=vehicle.id if vehicle else None,
            vehicle_code=vehicle.code if vehicle else "",
            vehicle_photo_version=photo_version(vehicle) if vehicle else "",
            vehicle_fuel_pct=vehicle.fuel_pct if vehicle else None,
            vehicle_odometer_mi=vehicle.odometer_mi if vehicle else None,
        )

    # Fleet: documents expiring, onboarding drivers, service coming up.
    drivers = list(
        await session.scalars(
            select(Driver).where(Driver.tenant_id == t, Driver.is_active.is_(True))
        )
    )
    vehicles = list(
        await session.scalars(
            select(Vehicle).where(Vehicle.tenant_id == t, Vehicle.is_active.is_(True))
        )
    )
    soon = today + timedelta(days=SERVICE_SOON_DAYS)
    service_due = sum(
        1
        for v in vehicles
        if v.status == VehicleStatus.IN_SERVICE
        and (
            (v.next_service_on is not None and v.next_service_on <= soon)
            or (v.next_service_mi is not None and v.next_service_mi <= v.odometer_mi)
        )
    )

    kinds = Counter(s.status for s in active_rows)
    return DashboardHome(
        time_zone=str(zone),
        today=today,
        generated_at=now,
        kpis=HomeKpis(
            active=active,
            active_last_week=active_last_week,
            in_transit=sum(kinds[s] for s in IN_MOTION),
            vehicles_on_road=vehicles_on_road,
            delivered_today=delivered_today,
            delivered_last_week=delivered_last_week,
            due_today=deliveries_today.due,
            delayed=len(delayed),
            worst_delay_minutes=max((s.delay_minutes for s in delayed), default=0),
            at_risk=len(at_risk),
            exceptions=ex.counts.all,
            exceptions_critical=ex.counts.critical,
            exceptions_high=ex.counts.high,
        ),
        brief=brief,
        featured=featured,
        on_road=on_road,
        stopped=stopped,
        deliveries_today=deliveries_today,
        on_time_7d=on_time_7d,
        compliance=_compliance(drivers, vehicles, today),
        attention=Attention(
            drivers_onboarding=sum(1 for d in drivers if d.onboarding),
            vehicles_service_due=service_due,
        ),
    )
