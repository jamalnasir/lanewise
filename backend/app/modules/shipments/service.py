import uuid
from datetime import datetime
from enum import StrEnum

from sqlalchemy import Select, case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.modules.crm.queries import customer_exists, customer_names
from app.modules.shipments.models import RiskLevel, Shipment, ShipmentEvent, ShipmentStatus
from app.modules.shipments.schemas import ShipmentCounts, ShipmentCreate, ShipmentOut
from app.modules.shipments.state import ACTIVE_STATUSES, assert_transition
from app.modules.tracking.share import share_url

IN_MOTION = (ShipmentStatus.PICKED_UP, ShipmentStatus.IN_TRANSIT, ShipmentStatus.OUT_FOR_DELIVERY)


class ShipmentView(StrEnum):
    ALL = "all"
    ACTIVE = "active"  # not delivered, cancelled or draft
    IN_TRANSIT = "in_transit"
    AT_RISK = "at_risk"
    DELAYED = "delayed"
    DELIVERED = "delivered"
    EXCEPTIONS = "exceptions"


def _view_filter(stmt: Select, view: ShipmentView) -> Select:
    match view:
        case ShipmentView.ACTIVE:
            return stmt.where(Shipment.status.in_(ACTIVE_STATUSES))
        case ShipmentView.IN_TRANSIT:
            return stmt.where(Shipment.status.in_(IN_MOTION))
        case ShipmentView.AT_RISK:
            return stmt.where(
                Shipment.status.in_(ACTIVE_STATUSES), Shipment.risk_level != RiskLevel.LOW
            )
        case ShipmentView.DELAYED:
            return stmt.where(Shipment.status.in_(ACTIVE_STATUSES), Shipment.delay_minutes > 0)
        case ShipmentView.DELIVERED:
            return stmt.where(Shipment.status == ShipmentStatus.DELIVERED)
        case ShipmentView.EXCEPTIONS:
            return stmt.where(Shipment.status == ShipmentStatus.FAILED)
    return stmt


# "Priority" sort: highest risk first, then soonest ETA.
_risk_rank = case(
    (Shipment.risk_level == RiskLevel.HIGH, 0),
    (Shipment.risk_level == RiskLevel.MEDIUM, 1),
    else_=2,
)


async def _counts(
    session: AsyncSession, tenant_id: uuid.UUID, customer_id: uuid.UUID | None = None
) -> ShipmentCounts:
    """Per-view counts for the tabs: the whole company, or one customer's shipments."""
    active = Shipment.status.in_(ACTIVE_STATUSES)
    scope = [Shipment.tenant_id == tenant_id]
    if customer_id:
        scope.append(Shipment.customer_id == customer_id)
    row = (
        await session.execute(
            select(
                func.count(),
                func.sum(case((Shipment.status.in_(IN_MOTION), 1), else_=0)),
                func.sum(case((active & (Shipment.risk_level != RiskLevel.LOW), 1), else_=0)),
                func.sum(case((active & (Shipment.delay_minutes > 0), 1), else_=0)),
                func.sum(case((Shipment.status == ShipmentStatus.DELIVERED, 1), else_=0)),
                func.sum(case((Shipment.status == ShipmentStatus.FAILED, 1), else_=0)),
            ).where(*scope)
        )
    ).one()
    values = [int(v or 0) for v in row]
    return ShipmentCounts(
        all=values[0],
        in_transit=values[1],
        at_risk=values[2],
        delayed=values[3],
        delivered=values[4],
        exceptions=values[5],
    )


async def to_out(
    session: AsyncSession, tenant_id: uuid.UUID, shipments: list[Shipment]
) -> list[ShipmentOut]:
    from app.modules.fleet.models import Driver  # fleet reads shipments; import late

    names = await customer_names(session, tenant_id, {s.customer_id for s in shipments})
    driver_ids = {s.driver_id for s in shipments if s.driver_id}
    photos = (
        {
            i: k.rsplit("/", 1)[-1][:12]
            for i, k in await session.execute(
                select(Driver.id, Driver.photo_key).where(
                    Driver.id.in_(driver_ids), Driver.photo_key != ""
                )
            )
        }
        if driver_ids
        else {}
    )
    out = []
    for s in shipments:
        item = ShipmentOut.model_validate(s)
        item.customer_name = names.get(s.customer_id, "")
        item.driver_photo_version = photos.get(s.driver_id, "") if s.driver_id else ""
        if s.status not in (ShipmentStatus.DRAFT, ShipmentStatus.CANCELLED):
            item.share_url = share_url(tenant_id, s.id)
        out.append(item)
    return out


SORTS = ("priority", "number", "status", "eta", "risk", "pickup")


async def list_shipments(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    view: ShipmentView,
    customer_id: uuid.UUID | None,
    q: str | None,
    limit: int,
    offset: int,
    *,
    driver_id: uuid.UUID | None = None,
    unassigned: bool = False,
    risk: RiskLevel | None = None,
    lane: tuple[str, str] | None = None,
    window: tuple[datetime, datetime] | None = None,
    sort: str = "priority",
    descending: bool = False,
) -> tuple[list[Shipment], int, ShipmentCounts]:
    """Shipments in a view, with optional filters. `window` keeps loads whose delivery window
    overlaps it (e.g. "today" in the viewer's zone); `lane` is (origin city, destination city)."""
    stmt = _view_filter(select(Shipment).where(Shipment.tenant_id == tenant_id), view)
    if customer_id:
        stmt = stmt.where(Shipment.customer_id == customer_id)
    if driver_id:
        stmt = stmt.where(Shipment.driver_id == driver_id)
    if unassigned:
        stmt = stmt.where(Shipment.driver_id.is_(None))
    if risk:
        stmt = stmt.where(Shipment.risk_level == risk)
    if lane:
        stmt = stmt.where(Shipment.origin_city == lane[0], Shipment.destination_city == lane[1])
    if window:
        stmt = stmt.where(
            Shipment.delivery_window_start < window[1], Shipment.delivery_window_end >= window[0]
        )
    if q:
        like = f"%{q.lower()}%"
        stmt = stmt.where(
            func.lower(Shipment.number).like(like)
            | func.lower(Shipment.driver_name).like(like)
            | func.lower(Shipment.origin_city).like(like)
            | func.lower(Shipment.destination_city).like(like)
            | func.lower(Shipment.tracking_number).like(like)
        )
    total = await session.scalar(select(func.count()).select_from(stmt.subquery()))

    def d(col):
        return col.desc() if descending else col.asc()

    order = {
        "priority": [_risk_rank, Shipment.eta.is_(None), Shipment.eta, Shipment.number],
        "number": [d(Shipment.number)],
        "status": [d(Shipment.status), Shipment.number],
        "eta": [Shipment.eta.is_(None), d(Shipment.eta), Shipment.number],
        # Risk: high first by default (rank ascending); descending flips to low first.
        "risk": [_risk_rank.desc() if descending else _risk_rank, Shipment.eta, Shipment.number],
        "pickup": [d(Shipment.pickup_window_start), Shipment.number],
    }[sort if sort in SORTS else "priority"]
    rows = await session.scalars(stmt.order_by(*order).limit(limit).offset(offset))
    return list(rows), int(total or 0), await _counts(session, tenant_id, customer_id)


async def lanes(session: AsyncSession, tenant_id: uuid.UUID, limit: int = 30) -> list[dict]:
    """The busiest lanes (origin → destination), for the lane filter."""
    rows = await session.execute(
        select(Shipment.origin_city, Shipment.destination_city, func.count())
        .where(Shipment.tenant_id == tenant_id)
        .group_by(Shipment.origin_city, Shipment.destination_city)
        .order_by(func.count().desc())
        .limit(limit)
    )
    return [{"origin": o, "destination": dst, "shipments": n} for o, dst, n in rows]


async def get_shipment(session: AsyncSession, tenant_id: uuid.UUID, shipment_id: uuid.UUID):
    shipment = await session.scalar(
        select(Shipment).where(Shipment.tenant_id == tenant_id, Shipment.id == shipment_id)
    )
    if shipment is None:
        raise NotFound(f"shipment {shipment_id} not found")
    return shipment


async def _next_number(session: AsyncSession, tenant_id: uuid.UUID) -> str:
    # Phase 1: replace with a per-tenant Postgres sequence to avoid races under load.
    count = await session.scalar(
        select(func.count()).select_from(Shipment).where(Shipment.tenant_id == tenant_id)
    )
    return f"SL-{40001 + int(count or 0)}"


async def create_shipment(
    session: AsyncSession, tenant_id: uuid.UUID, data: ShipmentCreate
) -> Shipment:
    if not await customer_exists(session, tenant_id, data.customer_id):
        raise NotFound(f"customer {data.customer_id} not found")
    from app.modules.fleet import service as fleet  # fleet imports this module

    driver_name, vehicle_label = data.driver_name, data.vehicle_label
    if data.driver_id:
        driver = await fleet.get_driver(session, tenant_id, data.driver_id)
        driver_name = driver.name
    if data.vehicle_id:
        vehicle_label = fleet.vehicle_label(
            await fleet.get_vehicle(session, tenant_id, data.vehicle_id)
        )
    status = ShipmentStatus.BOOKED if data.book else ShipmentStatus.DRAFT
    if data.book and driver_name:
        status = ShipmentStatus.ASSIGNED
    shipment = Shipment(
        tenant_id=tenant_id,
        number=await _next_number(session, tenant_id),
        customer_id=data.customer_id,
        customer_reference=data.customer_reference,
        origin_name=data.pickup.name,
        origin_line1=data.pickup.line1,
        origin_city=data.pickup.city,
        origin_region=data.pickup.region,
        origin_postal_code=data.pickup.postal_code,
        origin_country=data.pickup.country.upper(),
        origin_phone=data.pickup.phone,
        destination_name=data.delivery.name,
        destination_contact=data.delivery.contact,
        destination_line1=data.delivery.line1,
        destination_city=data.delivery.city,
        destination_region=data.delivery.region,
        destination_postal_code=data.delivery.postal_code,
        destination_country=data.delivery.country.upper(),
        destination_phone=data.delivery.phone,
        pickup_window_start=data.pickup.window_start,
        pickup_window_end=data.pickup.window_end,
        delivery_window_start=data.delivery.window_start,
        delivery_window_end=data.delivery.window_end,
        eta=data.delivery.window_end,
        pallets=data.pallets,
        weight_lb=data.weight_lb,
        length_in=data.length_in,
        width_in=data.width_in,
        height_in=data.height_in,
        commodity=data.commodity,
        equipment=data.equipment,
        special_instructions=data.special_instructions,
        route_label=data.route_label,
        distance_mi=data.distance_mi,
        driver_name=driver_name,
        vehicle_label=vehicle_label,
        driver_id=data.driver_id,
        vehicle_id=data.vehicle_id,
        status=status,
    )
    shipment.events = [
        ShipmentEvent(tenant_id=tenant_id, status=status, description=f"Shipment {status}")
    ]
    session.add(shipment)
    await session.flush()
    record_event(
        session,
        tenant_id,
        "shipment.created",
        str(shipment.id),
        {"number": shipment.number, "status": status},
    )
    await session.commit()
    return shipment


async def transition(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    shipment: Shipment,
    target: ShipmentStatus,
    description: str = "",
    location: str = "",
) -> Shipment:
    assert_transition(shipment.status, target)
    previous = shipment.status
    shipment.status = target
    if target == ShipmentStatus.DELIVERED:
        shipment.eta = utcnow()
        shipment.risk_level = RiskLevel.LOW
        shipment.delay_minutes = 0
    session.add(
        ShipmentEvent(
            tenant_id=tenant_id,
            shipment_id=shipment.id,
            status=target,
            description=description or f"Status changed to {target}",
            location=location,
        )
    )
    record_event(
        session,
        tenant_id,
        "shipment.status_changed",
        str(shipment.id),
        {"number": shipment.number, "from": previous, "to": target},
    )
    await session.commit()
    await session.refresh(shipment, ["events"])
    return shipment


async def rebook(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    shipment: Shipment,
    window_start: datetime,
    window_end: datetime,
    when: str,
) -> Shipment:
    """Books a failed delivery again for a new delivery window. The shipment goes back to
    assigned when it still has a driver, otherwise to booked; the pickup window moves by the
    same amount as the delivery window. `when` is the new time as people read it
    ("Thu 3 Dec, 09:00–11:00"), for the timeline."""
    if shipment.status != ShipmentStatus.FAILED:
        raise DomainError(f"{shipment.number} is {shipment.status}, not a failed delivery")
    if window_end <= window_start:
        raise DomainError("The new delivery window must end after it starts")
    if window_start <= utcnow():
        raise DomainError("The new delivery window has to be in the future")
    target = (
        ShipmentStatus.ASSIGNED
        if shipment.driver_id is not None or shipment.driver_name
        else ShipmentStatus.BOOKED
    )
    assert_transition(ShipmentStatus.FAILED, ShipmentStatus.BOOKED)
    if target == ShipmentStatus.ASSIGNED:
        assert_transition(ShipmentStatus.BOOKED, ShipmentStatus.ASSIGNED)
    previous = {
        "delivery_window_start": shipment.delivery_window_start.isoformat(),
        "delivery_window_end": shipment.delivery_window_end.isoformat(),
    }
    shift = window_start - shipment.delivery_window_start
    shipment.pickup_window_start += shift
    shipment.pickup_window_end += shift
    shipment.delivery_window_start = window_start
    shipment.delivery_window_end = window_end
    shipment.eta = window_end
    shipment.status = target
    shipment.delay_minutes = 0
    shipment.risk_level = RiskLevel.LOW
    shipment.status_note = ""
    session.add(
        ShipmentEvent(
            tenant_id=tenant_id,
            shipment_id=shipment.id,
            status=target,
            description=f"Rebooked for {when}"[:300],
            location=shipment.destination_city,
        )
    )
    record_event(
        session,
        tenant_id,
        "shipment.rebooked",
        str(shipment.id),
        {
            "number": shipment.number,
            "from": ShipmentStatus.FAILED,
            "to": target,
            "when": when,
            "delivery_window_start": window_start.isoformat(),
            "delivery_window_end": window_end.isoformat(),
            "previous": previous,
        },
    )
    await session.commit()
    await session.refresh(shipment, ["events"])
    return shipment


async def find_by_tracking_number(session: AsyncSession, tracking_number: str) -> Shipment | None:
    return await session.scalar(select(Shipment).where(Shipment.tracking_number == tracking_number))
