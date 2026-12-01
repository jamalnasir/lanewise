"""Vehicle maintenance: service records, fuel log, and the metrics computed from them.

Every number here comes from stored rows only: fuel economy and cost per mile from the fuel log
and completed service records (their odometer readings), utilization from the vehicle's
shipments. When there isn't enough data the metric is None, never an estimate.
"""

import csv
import io
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from enum import StrEnum
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import JSON, Date, ForeignKey, Integer, Numeric, String, Text, Uuid, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin, UtcDateTime
from app.core.email import EmailMessage, get_email_sender
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.modules.fleet.models import Driver, Vehicle, VehicleStatus
from app.modules.fleet.service import get_driver
from app.modules.shipments.models import Shipment
from app.modules.shipments.models import ShipmentStatus as S

WINDOW_DAYS = 30
DUE_SOON_DAYS = 7
LOW_FUEL_PCT = 25
# Shipment statuses that count as the vehicle being used that day.
USED = (S.PICKED_UP, S.IN_TRANSIT, S.OUT_FOR_DELIVERY, S.DELIVERED)


class ServiceKind(StrEnum):
    PM_A = "pm_a"
    PM_B = "pm_b"
    BRAKES = "brakes"
    TIRES = "tires"
    DOT_INSPECTION = "dot_inspection"
    REPAIR = "repair"
    OTHER = "other"


PM_KINDS = (ServiceKind.PM_A, ServiceKind.PM_B)
SERVICE_TITLES = {
    ServiceKind.PM_A: "PM-A service",
    ServiceKind.PM_B: "PM-B service",
    ServiceKind.BRAKES: "Brake service",
    ServiceKind.TIRES: "Tire service",
    ServiceKind.DOT_INSPECTION: "Annual DOT inspection",
    ServiceKind.REPAIR: "Repair",
    ServiceKind.OTHER: "Service",
}


class ServiceStatus(StrEnum):
    SCHEDULED = "scheduled"
    DONE = "done"
    CANCELLED = "cancelled"


class ServiceRecord(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "vehicle_service_records"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    vehicle_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("vehicles.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[ServiceKind] = mapped_column(String(20), default=ServiceKind.OTHER)
    title: Mapped[str] = mapped_column(String(120), default="")
    status: Mapped[ServiceStatus] = mapped_column(String(12), default=ServiceStatus.SCHEDULED)
    scheduled_for: Mapped[datetime] = mapped_column(UtcDateTime())
    completed_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    odometer_mi: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cost: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    shop: Mapped[str] = mapped_column(String(120), default="")
    extra_items: Mapped[list[str]] = mapped_column(JSON, default=list)
    notes: Mapped[str] = mapped_column(Text, default="")
    # Scheduling put the vehicle in the shop; finishing or cancelling puts it back in service.
    marked_in_shop: Mapped[bool] = mapped_column(default=False)


class FuelLog(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "vehicle_fuel_logs"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    vehicle_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("vehicles.id", ondelete="CASCADE"), index=True
    )
    filled_on: Mapped[date] = mapped_column(Date)
    gallons: Mapped[Decimal] = mapped_column(Numeric(8, 2))
    cost: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    odometer_mi: Mapped[int | None] = mapped_column(Integer, nullable=True)
    location: Mapped[str] = mapped_column(String(120), default="")


# ---------------------------------------------------------------- metrics (pure)


def mpg(fills: list[FuelLog]) -> tuple[float | None, int, Decimal]:
    """(mpg, miles, gallons) over these fills. Miles run from the first to the last odometer
    reading; the first fill's gallons are excluded (that fuel was burned before it)."""
    read = sorted((f for f in fills if f.odometer_mi is not None), key=lambda f: f.odometer_mi)
    if len(read) < 2:
        return None, 0, Decimal(0)
    miles = read[-1].odometer_mi - read[0].odometer_mi
    gallons = sum((Decimal(f.gallons) for f in read[1:]), Decimal(0))
    if miles <= 0 or gallons <= 0:
        return None, 0, Decimal(0)
    return round(miles / float(gallons), 1), miles, gallons


def cost_per_mile(fills: list[FuelLog], services: list[ServiceRecord]) -> float | None:
    """(Fuel cost + completed service cost) / miles, with miles from every odometer reading in
    the fills and completed service records. The first fill's cost is left out, as in mpg."""
    readings = [f.odometer_mi for f in fills if f.odometer_mi is not None] + [
        s.odometer_mi for s in services if s.odometer_mi is not None
    ]
    if len(readings) < 2 or max(readings) <= min(readings):
        return None
    ordered = sorted(fills, key=lambda f: (f.odometer_mi is None, f.odometer_mi or 0, f.filled_on))
    fuel = sum((Decimal(f.cost or 0) for f in ordered[1:]), Decimal(0))
    service = sum((Decimal(s.cost or 0) for s in services), Decimal(0))
    return round(float(fuel + service) / (max(readings) - min(readings)), 3)


def used_days(shipments: list[Shipment], since: date, today: date) -> set[date]:
    days: set[date] = set()
    for s in shipments:
        start = s.pickup_window_start.date()
        end = (s.eta or s.delivery_window_end).date()
        if s.status != S.DELIVERED:  # still on the road: counts through today
            end = max(end, today) if start <= today else end
        d = max(start, since)
        while d <= min(end, today):
            days.add(d)
            d += timedelta(days=1)
    return days


@dataclass
class Metrics:
    mpg_30d: float | None = None
    miles_30d: int = 0
    gallons_30d: Decimal = Decimal(0)
    fills_30d: int = 0
    cost_per_mile_30d: float | None = None
    utilization_30d: float | None = None
    next_scheduled: datetime | None = None


async def metrics(
    session: AsyncSession, tenant_id: uuid.UUID, ids: list[uuid.UUID], today: date
) -> dict[uuid.UUID, Metrics]:
    out: dict[uuid.UUID, Metrics] = {i: Metrics() for i in ids}
    if not ids:
        return out
    since = today - timedelta(days=WINDOW_DAYS - 1)
    fills: dict[uuid.UUID, list[FuelLog]] = defaultdict(list)
    for f in await session.scalars(
        select(FuelLog).where(
            FuelLog.tenant_id == tenant_id, FuelLog.vehicle_id.in_(ids), FuelLog.filled_on >= since
        )
    ):
        fills[f.vehicle_id].append(f)
    done: dict[uuid.UUID, list[ServiceRecord]] = defaultdict(list)
    for s in await session.scalars(
        select(ServiceRecord).where(
            ServiceRecord.tenant_id == tenant_id,
            ServiceRecord.vehicle_id.in_(ids),
            (ServiceRecord.status == ServiceStatus.SCHEDULED)
            | (
                (ServiceRecord.status == ServiceStatus.DONE) & (ServiceRecord.completed_on >= since)
            ),
        )
    ):
        if s.status == ServiceStatus.DONE:
            done[s.vehicle_id].append(s)
        else:
            m = out[s.vehicle_id]
            if m.next_scheduled is None or s.scheduled_for < m.next_scheduled:
                m.next_scheduled = s.scheduled_for
    used: dict[uuid.UUID, list[Shipment]] = defaultdict(list)
    for s in await session.scalars(
        select(Shipment).where(
            Shipment.tenant_id == tenant_id,
            Shipment.vehicle_id.in_(ids),
            Shipment.status.in_(USED),
            Shipment.pickup_window_start
            < datetime.combine(today + timedelta(days=1), time.min, tzinfo=UTC),
        )
    ):
        used[s.vehicle_id].append(s)
    for i in ids:
        m = out[i]
        m.mpg_30d, m.miles_30d, m.gallons_30d = mpg(fills[i])
        m.fills_30d = len(fills[i])
        m.cost_per_mile_30d = cost_per_mile(fills[i], done[i])
        m.utilization_30d = round(len(used_days(used[i], since, today)) / WINDOW_DAYS, 3)
    return out


def service_due(v: Vehicle, m: Metrics, today: date) -> bool:
    """Next service date within a week (or past), or a service visit booked within a week."""
    horizon = today + timedelta(days=DUE_SOON_DAYS)
    if v.next_service_on is not None and v.next_service_on <= horizon:
        return True
    return m.next_scheduled is not None and m.next_scheduled.date() <= horizon


def low_fuel(v: Vehicle) -> bool:
    return v.fuel_pct is not None and v.fuel_pct < LOW_FUEL_PCT


async def average_shop_days(session: AsyncSession, tenant_id: uuid.UUID, today: date):
    """Average days from booked visit to completion, over the last 90 days' completed visits."""
    rows = list(
        await session.scalars(
            select(ServiceRecord).where(
                ServiceRecord.tenant_id == tenant_id,
                ServiceRecord.status == ServiceStatus.DONE,
                ServiceRecord.completed_on >= today - timedelta(days=90),
            )
        )
    )
    if not rows:
        return None
    days = [max((r.completed_on - r.scheduled_for.date()).days, 0) + 1 for r in rows]
    return round(sum(days) / len(days), 1)


# ---------------------------------------------------------------- service records


async def list_service(
    session: AsyncSession, tenant_id: uuid.UUID, vehicle_id: uuid.UUID, limit: int | None = None
) -> list[ServiceRecord]:
    stmt = (
        select(ServiceRecord)
        .where(ServiceRecord.tenant_id == tenant_id, ServiceRecord.vehicle_id == vehicle_id)
        .order_by(ServiceRecord.scheduled_for.desc())
    )
    return list(await session.scalars(stmt.limit(limit) if limit else stmt))


async def lifetime_service_cost(
    session: AsyncSession, tenant_id: uuid.UUID, vehicle_id: uuid.UUID
) -> Decimal:
    rows = await session.scalars(
        select(ServiceRecord.cost).where(
            ServiceRecord.tenant_id == tenant_id,
            ServiceRecord.vehicle_id == vehicle_id,
            ServiceRecord.status == ServiceStatus.DONE,
        )
    )
    return sum((Decimal(c) for c in rows if c is not None), Decimal(0))


async def scheduled_service(session: AsyncSession, tenant_id: uuid.UUID) -> list[ServiceRecord]:
    """Every booked visit across the fleet, soonest first (overdue ones included)."""
    return list(
        await session.scalars(
            select(ServiceRecord)
            .where(
                ServiceRecord.tenant_id == tenant_id,
                ServiceRecord.status == ServiceStatus.SCHEDULED,
            )
            .order_by(ServiceRecord.scheduled_for)
        )
    )


async def get_service(
    session: AsyncSession, tenant_id: uuid.UUID, vehicle_id: uuid.UUID, record_id: uuid.UUID
) -> ServiceRecord:
    r = await session.scalar(
        select(ServiceRecord).where(
            ServiceRecord.tenant_id == tenant_id,
            ServiceRecord.vehicle_id == vehicle_id,
            ServiceRecord.id == record_id,
        )
    )
    if r is None:
        raise NotFound("Service record not found")
    return r


async def _notify_driver(
    session: AsyncSession, tenant_id: uuid.UUID, v: Vehicle, r: ServiceRecord
) -> str | None:
    from app.modules.workspace.service import customer_identity, get_profile

    driver = await session.scalar(
        select(Driver).where(
            Driver.tenant_id == tenant_id, Driver.vehicle_id == v.id, Driver.is_active.is_(True)
        )
    )
    if driver is None or not driver.email:
        return None
    profile = await get_profile(session, tenant_id)
    try:
        zone = ZoneInfo(profile.time_zone or "UTC")
    except Exception:  # an unknown zone name: fall back to UTC rather than fail the booking
        zone = ZoneInfo("UTC")
    when = r.scheduled_for.astimezone(zone).strftime("%a %b %d at %H:%M")
    from_name, reply_to = await customer_identity(session, tenant_id, "Dispatch")
    extras = f"\n\nAlso at this visit: {', '.join(r.extra_items)}." if r.extra_items else ""
    notes = f"\n\nNotes: {r.notes}" if r.notes else ""
    await get_email_sender().send(
        EmailMessage(
            to=driver.email,
            subject=f"{v.code} is booked for {r.title}",
            text=(
                f"Hi {driver.name.split()[0]},\n\n{v.code} is booked for {r.title}"
                f"{f' at {r.shop}' if r.shop else ''} on {when}.{extras}{notes}"
            ),
            from_name=from_name,
            reply_to=reply_to,
        )
    )
    return driver.email


async def schedule_service(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    v: Vehicle,
    data: dict[str, Any],
    *,
    notify_driver: bool = False,
    mark_in_shop: bool = False,
) -> tuple[ServiceRecord, str | None]:
    kind = ServiceKind(data.get("kind") or ServiceKind.OTHER)
    r = ServiceRecord(
        tenant_id=tenant_id,
        vehicle_id=v.id,
        status=ServiceStatus.SCHEDULED,
        **(
            data
            | {"kind": kind, "title": (data.get("title") or "").strip() or SERVICE_TITLES[kind]}
        ),
    )
    if mark_in_shop and v.status == VehicleStatus.IN_SERVICE:
        v.status = VehicleStatus.IN_SHOP
        r.marked_in_shop = True
    session.add(r)
    await session.flush()
    notified = await _notify_driver(session, tenant_id, v, r) if notify_driver else None
    record_event(
        session,
        tenant_id,
        "vehicle.service_scheduled",
        str(r.id),
        {
            "vehicle": v.code,
            "kind": kind,
            "scheduled_for": r.scheduled_for.isoformat(),
            "in_shop": r.marked_in_shop,
            "notified": notified,
        },
    )
    await session.commit()
    return r, notified


def _open(r: ServiceRecord) -> None:
    if r.status != ServiceStatus.SCHEDULED:
        raise DomainError(f"This service is already {r.status}")


async def update_service(
    session: AsyncSession, tenant_id: uuid.UUID, r: ServiceRecord, data: dict[str, Any]
) -> ServiceRecord:
    for k, value in data.items():
        setattr(r, k, value)
    record_event(session, tenant_id, "vehicle.service_updated", str(r.id), {"fields": sorted(data)})
    await session.commit()
    return r


def _back_in_service(v: Vehicle, r: ServiceRecord) -> None:
    if r.marked_in_shop and v.status == VehicleStatus.IN_SHOP:
        v.status = VehicleStatus.IN_SERVICE


async def complete_service(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    v: Vehicle,
    r: ServiceRecord,
    *,
    completed_on: date,
    odometer_mi: int | None,
    cost: Decimal | None,
    notes: str | None = None,
) -> ServiceRecord:
    """Marks the visit done. The vehicle's odometer moves up to the reading; a PM visit also
    sets the next service mileage (reading + PM interval) and clears a due date it satisfied."""
    _open(r)
    r.status = ServiceStatus.DONE
    r.completed_on = completed_on
    r.odometer_mi = odometer_mi
    r.cost = cost
    if notes is not None:
        r.notes = notes
    if odometer_mi is not None and odometer_mi > v.odometer_mi:
        v.odometer_mi = odometer_mi
    if r.kind in PM_KINDS:
        if v.pm_interval_mi:
            v.next_service_mi = (odometer_mi or v.odometer_mi) + v.pm_interval_mi
        if v.next_service_on is not None and v.next_service_on <= completed_on:
            v.next_service_on = None
    if r.kind == ServiceKind.DOT_INSPECTION and (
        v.inspection_due_on is None or v.inspection_due_on <= completed_on + timedelta(days=60)
    ):
        v.inspection_due_on = completed_on.replace(year=completed_on.year + 1)
    _back_in_service(v, r)
    record_event(
        session,
        tenant_id,
        "vehicle.service_completed",
        str(r.id),
        {
            "vehicle": v.code,
            "kind": r.kind,
            "odometer_mi": odometer_mi,
            "cost": str(cost) if cost is not None else None,
        },
    )
    await session.commit()
    return r


async def cancel_service(
    session: AsyncSession, tenant_id: uuid.UUID, v: Vehicle, r: ServiceRecord
) -> ServiceRecord:
    _open(r)
    r.status = ServiceStatus.CANCELLED
    _back_in_service(v, r)
    record_event(session, tenant_id, "vehicle.service_cancelled", str(r.id), {"vehicle": v.code})
    await session.commit()
    return r


async def delete_service(
    session: AsyncSession, tenant_id: uuid.UUID, v: Vehicle, r: ServiceRecord
) -> None:
    if r.status == ServiceStatus.SCHEDULED:
        _back_in_service(v, r)
    await session.delete(r)
    record_event(
        session,
        tenant_id,
        "vehicle.service_deleted",
        str(r.id),
        {"vehicle": v.code, "title": r.title},
    )
    await session.commit()


# ---------------------------------------------------------------- fuel log


async def list_fuel(
    session: AsyncSession, tenant_id: uuid.UUID, vehicle_id: uuid.UUID, limit: int | None = None
) -> list[FuelLog]:
    stmt = (
        select(FuelLog)
        .where(FuelLog.tenant_id == tenant_id, FuelLog.vehicle_id == vehicle_id)
        .order_by(FuelLog.filled_on.desc(), FuelLog.created_at.desc())
    )
    return list(await session.scalars(stmt.limit(limit) if limit else stmt))


async def add_fuel(
    session: AsyncSession, tenant_id: uuid.UUID, v: Vehicle, data: dict[str, Any]
) -> FuelLog:
    f = FuelLog(tenant_id=tenant_id, vehicle_id=v.id, **data)
    if f.odometer_mi is not None and f.odometer_mi > v.odometer_mi:
        v.odometer_mi = f.odometer_mi
    session.add(f)
    await session.flush()
    record_event(
        session,
        tenant_id,
        "vehicle.fuel_logged",
        str(f.id),
        {"vehicle": v.code, "gallons": str(f.gallons), "odometer_mi": f.odometer_mi},
    )
    await session.commit()
    return f


async def delete_fuel(
    session: AsyncSession, tenant_id: uuid.UUID, v: Vehicle, fuel_id: uuid.UUID
) -> None:
    f = await session.scalar(
        select(FuelLog).where(
            FuelLog.tenant_id == tenant_id, FuelLog.vehicle_id == v.id, FuelLog.id == fuel_id
        )
    )
    if f is None:
        raise NotFound("Fuel entry not found")
    await session.delete(f)
    record_event(session, tenant_id, "vehicle.fuel_deleted", str(f.id), {"vehicle": v.code})
    await session.commit()


# ---------------------------------------------------------------- driver and report


async def reassign_driver(
    session: AsyncSession, tenant_id: uuid.UUID, v: Vehicle, driver_id: uuid.UUID | None
) -> Driver | None:
    """Sets which driver regularly uses this vehicle; any other driver who had it loses it."""
    driver = await get_driver(session, tenant_id, driver_id) if driver_id else None
    if driver is not None and not driver.is_active:
        raise DomainError(f"{driver.name} is no longer a driver here")
    for d in await session.scalars(
        select(Driver).where(Driver.tenant_id == tenant_id, Driver.vehicle_id == v.id)
    ):
        if driver is None or d.id != driver.id:
            d.vehicle_id = None
    if driver is not None:
        driver.vehicle_id = v.id
    record_event(
        session,
        tenant_id,
        "vehicle.driver_reassigned",
        str(v.id),
        {"vehicle": v.code, "driver_id": str(driver.id) if driver else None},
    )
    await session.commit()
    return driver


REPORT_FIELDS = [
    ("Code", "code"),
    ("Type", "kind"),
    ("Make", "make"),
    ("Model", "model"),
    ("Year", "year"),
    ("Engine", "engine"),
    ("Fuel type", "fuel_type"),
    ("Plate", "plate"),
    ("Plate state", "plate_state"),
    ("VIN", "vin"),
    ("Registration expires", "registration_expires_on"),
    ("GVWR (lb)", "gvwr_lb"),
    ("Axles", "axles"),
    ("Ownership", "ownership"),
    ("In service since", "in_service_on"),
    ("Status", "status"),
    ("Odometer (mi)", "odometer_mi"),
    ("Home base", "home_base"),
    ("Trailer", "trailer"),
    ("ELD device", "eld_device"),
    ("PM interval (mi)", "pm_interval_mi"),
    ("Next service on", "next_service_on"),
    ("Next service at (mi)", "next_service_mi"),
    ("DOT inspection due", "inspection_due_on"),
    ("Insurance policy", "insurance_policy"),
    ("Insurance expires", "insurance_expires_on"),
    ("Toll tag", "toll_tag"),
]


def _cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.isoformat(timespec="minutes")
    if isinstance(value, date):
        return value.isoformat()
    return str(value)


async def report_csv(
    session: AsyncSession, tenant_id: uuid.UUID, v: Vehicle, driver: Driver | None
) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Vehicle"])
    for label, attr in REPORT_FIELDS:
        w.writerow([label, _cell(getattr(v, attr))])
    w.writerow(["Driver", driver.name if driver else ""])
    w.writerow([])
    w.writerow(["Service history"])
    w.writerow(
        ["Scheduled for", "Completed on", "Type", "Title", "Status", "Shop", "Odometer (mi)",
         "Cost", "Also done", "Notes"]
    )  # fmt: skip
    for r in await list_service(session, tenant_id, v.id):
        w.writerow(
            [_cell(r.scheduled_for), _cell(r.completed_on), r.kind, r.title, r.status, r.shop,
             _cell(r.odometer_mi), _cell(r.cost), "; ".join(r.extra_items or []), r.notes]
        )  # fmt: skip
    w.writerow([])
    w.writerow(["Fuel log"])
    w.writerow(["Filled on", "Gallons", "Cost", "Odometer (mi)", "Location"])
    for f in await list_fuel(session, tenant_id, v.id):
        w.writerow(
            [_cell(f.filled_on), _cell(f.gallons), _cell(f.cost), _cell(f.odometer_mi), f.location]
        )
    return buf.getvalue()
