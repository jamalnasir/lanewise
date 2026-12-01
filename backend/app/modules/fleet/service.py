"""Drivers and vehicles: CRUD, live status from their shipments, and assignment."""

import re
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.errors import Conflict, DomainError, NotFound
from app.core.outbox import record_event
from app.modules.fleet.models import Driver, DutyStatus, Vehicle, VehicleStatus
from app.modules.shipments.models import Shipment, ShipmentEvent
from app.modules.shipments.models import ShipmentStatus as S

MOVING = (S.PICKED_UP, S.IN_TRANSIT, S.OUT_FOR_DELIVERY)
# A driver's "current" load: the most urgent one not yet finished.
CURRENT = (S.OUT_FOR_DELIVERY, S.IN_TRANSIT, S.PICKED_UP, S.ASSIGNED, S.BOOKED, S.FAILED)
EXPIRY_WARNING_DAYS = 30
SERVICE_WARNING_DAYS = 14
SERVICE_WARNING_MI = 1000


@dataclass
class Stats:
    current: Shipment | None = None
    deliveries_30d: int = 0
    on_time_30d: int = 0
    recent: list[Shipment] = field(default_factory=list)

    @property
    def on_time_rate(self) -> float | None:
        return round(self.on_time_30d / self.deliveries_30d, 3) if self.deliveries_30d else None


def _rank(s: Shipment) -> int:
    return CURRENT.index(S(s.status)) if s.status in CURRENT else 99


async def _stats(
    session: AsyncSession, tenant_id: uuid.UUID, column, ids: list[uuid.UUID], recent: int = 0
) -> dict[uuid.UUID, Stats]:
    """Current load and 30-day delivery stats per driver (or vehicle), from their shipments."""
    out: dict[uuid.UUID, Stats] = defaultdict(Stats)
    if not ids:
        return out
    since = utcnow() - timedelta(days=30)
    rows = await session.scalars(
        select(Shipment)
        .where(Shipment.tenant_id == tenant_id, column.in_(ids))
        .order_by(Shipment.delivery_window_end.desc())
    )
    for s in rows:
        st = out[getattr(s, column.key)]
        if s.status in CURRENT and (st.current is None or _rank(s) < _rank(st.current)):
            st.current = s
        if s.status == S.DELIVERED and (s.eta or s.delivery_window_end) >= since:
            st.deliveries_30d += 1
            st.on_time_30d += int(s.delay_minutes == 0)
        if len(st.recent) < recent:
            st.recent.append(s)
    return out


ONBOARDING_CHECKS: dict[str, str] = {
    "cdl_verified": "CDL valid on the state record",
    "medical_card": "Medical card on file",
    "mvr": "Driving record (MVR) reviewed",
    "drug_test": "Pre-employment drug test",
    "clearinghouse": "Clearinghouse query",
    "tsa": "TSA threat assessment",  # only for hazmat
}
CHECK_STATUSES = ("pending", "done", "attention")


def required_checks(d: Driver) -> list[str]:
    hazmat = "hazmat" in (d.endorsements or [])
    return [k for k in ONBOARDING_CHECKS if k != "tsa" or hazmat]


def check_list(d: Driver) -> list[dict]:
    checks = d.checks or {}
    return [
        {
            "key": k,
            "label": ONBOARDING_CHECKS[k],
            "status": checks.get(k, {}).get("status", "pending"),
            "note": checks.get(k, {}).get("note", ""),
            "at": checks.get(k, {}).get("at"),
            "by": checks.get(k, {}).get("by", ""),
        }
        for k in required_checks(d)
    ]


async def set_check(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    d: Driver,
    key: str,
    status: str,
    note: str,
    by: str,
) -> Driver:
    if key not in required_checks(d):
        raise DomainError(f"{key} isn't a check {d.name} needs")
    if status not in CHECK_STATUSES:
        raise DomainError(f"Unknown check status {status}")
    checks = dict(d.checks or {})
    checks[key] = {"status": status, "note": note, "at": utcnow().isoformat(), "by": by}
    d.checks = checks  # reassign so the JSON change is saved
    record_event(
        session, tenant_id, "driver.check_updated", str(d.id), {"check": key, "status": status}
    )
    if d.onboarding and all(c["status"] == "done" for c in check_list(d)):
        d.onboarding = False
        record_event(session, tenant_id, "driver.onboarded", str(d.id), {"code": d.code})
    await session.commit()
    return d


def driver_status(d: Driver, current: Shipment | None) -> str:
    """driving | onboarding | assigned | available | on_break | off_duty"""
    if current is not None and current.status in MOVING:
        return "driving"
    if d.onboarding:
        return "onboarding"
    if d.duty_status == DutyStatus.OFF_DUTY:
        return "off_duty"
    if d.duty_status == DutyStatus.ON_BREAK:
        return "on_break"
    if current is not None and current.status in (S.ASSIGNED, S.BOOKED):
        return "assigned"
    return "available"


def _expiry_alerts(pairs: list[tuple[str, date | None]], today: date) -> list[str]:
    alerts = []
    for label, when in pairs:
        if when is None:
            continue
        days = (when - today).days
        if days < 0:
            alerts.append(f"{label} expired {when.isoformat()}")
        elif days <= EXPIRY_WARNING_DAYS:
            alerts.append(f"{label} expires in {days} day{'s' if days != 1 else ''}")
    return alerts


def driver_alerts(d: Driver, today: date) -> list[str]:
    return _expiry_alerts(
        [("Licence", d.license_expires_on), ("Medical card", d.medical_expires_on)], today
    )


def vehicle_alerts(v: Vehicle, today: date) -> list[str]:
    alerts = []
    if v.status == VehicleStatus.IN_SHOP:
        alerts.append("In the shop")
    elif v.status == VehicleStatus.OUT_OF_SERVICE:
        alerts.append("Out of service")
    if v.next_service_on is not None:
        days = (v.next_service_on - today).days
        if days < 0:
            alerts.append(f"Service overdue since {v.next_service_on.isoformat()}")
        elif days <= SERVICE_WARNING_DAYS:
            alerts.append(f"Service due in {days} day{'s' if days != 1 else ''}")
    if v.next_service_mi is not None and v.next_service_mi - v.odometer_mi <= SERVICE_WARNING_MI:
        left = v.next_service_mi - v.odometer_mi
        alerts.append("Service mileage reached" if left <= 0 else f"Service due in {left:,} mi")
    if v.fuel_pct is not None and v.fuel_pct < 20:
        alerts.append(f"Fuel {v.fuel_pct}%")
    alerts += _expiry_alerts(
        [
            ("Registration", v.registration_expires_on),
            ("Insurance", v.insurance_expires_on),
        ],
        today,
    )
    if v.inspection_due_on is not None:
        days = (v.inspection_due_on - today).days
        if days < 0:
            alerts.append(f"DOT inspection overdue since {v.inspection_due_on.isoformat()}")
        elif days <= EXPIRY_WARNING_DAYS:
            alerts.append(f"DOT inspection due in {days} day{'s' if days != 1 else ''}")
    return alerts


# ---------------------------------------------------------------- drivers


async def get_driver(session: AsyncSession, tenant_id: uuid.UUID, driver_id: uuid.UUID) -> Driver:
    d = await session.scalar(
        select(Driver).where(Driver.tenant_id == tenant_id, Driver.id == driver_id)
    )
    if d is None:
        raise NotFound("Driver not found")
    return d


async def list_drivers(
    session: AsyncSession, tenant_id: uuid.UUID, q: str | None = None
) -> list[Driver]:
    stmt = select(Driver).where(Driver.tenant_id == tenant_id, Driver.is_active.is_(True))
    if q:
        like = f"%{q.lower()}%"
        stmt = stmt.where(func.lower(Driver.name).like(like) | func.lower(Driver.code).like(like))
    return list(await session.scalars(stmt.order_by(Driver.name)))


async def driver_stats(
    session: AsyncSession, tenant_id: uuid.UUID, ids: list[uuid.UUID], recent: int = 0
) -> dict[uuid.UUID, Stats]:
    return await _stats(session, tenant_id, Shipment.driver_id, ids, recent)


async def _next_code(session: AsyncSession, model, tenant_id: uuid.UUID, prefix: str, start: int):
    codes = await session.scalars(select(model.code).where(model.tenant_id == tenant_id))
    numbers = [int(m.group(1)) for c in codes if (m := re.search(r"(\d+)$", c or ""))]
    return f"{prefix}{max(numbers, default=start) + 1}"


async def _check_vehicle(session: AsyncSession, tenant_id: uuid.UUID, vehicle_id: uuid.UUID | None):
    if vehicle_id is not None:
        await get_vehicle(session, tenant_id, vehicle_id)


async def create_driver(session: AsyncSession, tenant_id: uuid.UUID, data: dict) -> Driver:
    await _check_vehicle(session, tenant_id, data.get("vehicle_id"))
    data = dict(data)
    # New drivers go through onboarding checks unless they're already onboarded elsewhere.
    onboarding = not data.pop("skip_onboarding", False)
    d = Driver(
        tenant_id=tenant_id,
        code=await _next_code(session, Driver, tenant_id, "DRV-", 2000),
        onboarding=onboarding,
        checks={},
        **data,
    )
    session.add(d)
    await session.flush()
    record_event(session, tenant_id, "driver.created", str(d.id), {"code": d.code})
    await session.commit()
    return d


async def update_driver(
    session: AsyncSession, tenant_id: uuid.UUID, d: Driver, data: dict
) -> Driver:
    if "vehicle_id" in data:
        await _check_vehicle(session, tenant_id, data["vehicle_id"])
    for k, v in data.items():
        setattr(d, k, v)
    if "name" in data:  # keep the display copy on open shipments in step
        for s in await session.scalars(
            select(Shipment).where(Shipment.driver_id == d.id, Shipment.status.in_(CURRENT))
        ):
            s.driver_name = d.name
    record_event(session, tenant_id, "driver.updated", str(d.id), {"fields": sorted(data)})
    await session.commit()
    return d


async def deactivate_driver(session: AsyncSession, tenant_id: uuid.UUID, d: Driver) -> None:
    stats = (await driver_stats(session, tenant_id, [d.id]))[d.id]
    if stats.current is not None:
        raise Conflict(f"{d.name} still has {stats.current.number}. Reassign it first.")
    d.is_active = False
    record_event(session, tenant_id, "driver.removed", str(d.id), {})
    await session.commit()


# ---------------------------------------------------------------- vehicles


async def get_vehicle(
    session: AsyncSession, tenant_id: uuid.UUID, vehicle_id: uuid.UUID
) -> Vehicle:
    v = await session.scalar(
        select(Vehicle).where(Vehicle.tenant_id == tenant_id, Vehicle.id == vehicle_id)
    )
    if v is None:
        raise NotFound("Vehicle not found")
    return v


async def list_vehicles(
    session: AsyncSession, tenant_id: uuid.UUID, q: str | None = None
) -> list[Vehicle]:
    stmt = select(Vehicle).where(Vehicle.tenant_id == tenant_id, Vehicle.is_active.is_(True))
    if q:
        like = f"%{q.lower()}%"
        stmt = stmt.where(
            func.lower(Vehicle.code).like(like)
            | func.lower(Vehicle.kind).like(like)
            | func.lower(Vehicle.plate).like(like)
        )
    return list(await session.scalars(stmt.order_by(Vehicle.code)))


async def vehicle_stats(
    session: AsyncSession, tenant_id: uuid.UUID, ids: list[uuid.UUID], recent: int = 0
) -> dict[uuid.UUID, Stats]:
    return await _stats(session, tenant_id, Shipment.vehicle_id, ids, recent)


async def drivers_by_vehicle(
    session: AsyncSession, tenant_id: uuid.UUID
) -> dict[uuid.UUID, Driver]:
    rows = await session.scalars(
        select(Driver).where(
            Driver.tenant_id == tenant_id,
            Driver.is_active.is_(True),
            Driver.vehicle_id.is_not(None),
        )
    )
    return {d.vehicle_id: d for d in rows}


async def create_vehicle(session: AsyncSession, tenant_id: uuid.UUID, data: dict) -> Vehicle:
    code = (data.pop("code", "") or "").strip().upper()
    if not code:
        code = await _next_code(session, Vehicle, tenant_id, "V-", 300)
    if await session.scalar(
        select(Vehicle.id).where(Vehicle.tenant_id == tenant_id, Vehicle.code == code)
    ):
        raise Conflict(f"Vehicle {code} already exists")
    v = Vehicle(tenant_id=tenant_id, code=code, **data)
    session.add(v)
    await session.flush()
    record_event(session, tenant_id, "vehicle.created", str(v.id), {"code": v.code})
    await session.commit()
    return v


def vehicle_label(v: Vehicle) -> str:
    return f"{v.code} · {v.kind}" if v.kind else v.code


async def update_vehicle(
    session: AsyncSession, tenant_id: uuid.UUID, v: Vehicle, data: dict
) -> Vehicle:
    for k, value in data.items():
        setattr(v, k, value)
    if "kind" in data:
        for s in await session.scalars(
            select(Shipment).where(Shipment.vehicle_id == v.id, Shipment.status.in_(CURRENT))
        ):
            s.vehicle_label = vehicle_label(v)
    record_event(session, tenant_id, "vehicle.updated", str(v.id), {"fields": sorted(data)})
    await session.commit()
    return v


async def deactivate_vehicle(session: AsyncSession, tenant_id: uuid.UUID, v: Vehicle) -> None:
    stats = (await vehicle_stats(session, tenant_id, [v.id]))[v.id]
    if stats.current is not None:
        raise Conflict(f"{v.code} is on {stats.current.number}. Reassign it first.")
    v.is_active = False
    for d in await session.scalars(select(Driver).where(Driver.vehicle_id == v.id)):
        d.vehicle_id = None
    record_event(session, tenant_id, "vehicle.removed", str(v.id), {})
    await session.commit()


# ---------------------------------------------------------------- assignment


async def assign(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    shipment: Shipment,
    driver_id: uuid.UUID | None,
    vehicle_id: uuid.UUID | None,
) -> Shipment:
    """Sets the shipment's driver and vehicle. A booked shipment becomes assigned when it gets a
    driver, and goes back to booked when its driver is removed."""
    if shipment.status in (S.DELIVERED, S.CANCELLED):
        raise DomainError(f"{shipment.number} is {shipment.status}; it can't be reassigned")
    driver = await get_driver(session, tenant_id, driver_id) if driver_id else None
    if driver is not None and not driver.is_active:
        raise DomainError(f"{driver.name} is no longer a driver here")
    if driver is not None and driver.onboarding:
        raise DomainError(f"{driver.name} is still onboarding. Finish their checks first.")
    vehicle = await get_vehicle(session, tenant_id, vehicle_id) if vehicle_id else None
    if vehicle is not None and vehicle.status != VehicleStatus.IN_SERVICE:
        raise DomainError(f"{vehicle.code} is {vehicle.status.replace('_', ' ')}")
    shipment.driver_id = driver.id if driver else None
    shipment.driver_name = driver.name if driver else ""
    shipment.vehicle_id = vehicle.id if vehicle else None
    shipment.vehicle_label = vehicle_label(vehicle) if vehicle else ""
    before = shipment.status
    if driver and shipment.status == S.BOOKED:
        shipment.status = S.ASSIGNED
    elif not driver and shipment.status == S.ASSIGNED:
        shipment.status = S.BOOKED
    text = (
        f"Assigned to {driver.name}" + (f" · {vehicle.code}" if vehicle else "")
        if driver
        else "Driver removed"
    )
    session.add(
        ShipmentEvent(
            tenant_id=tenant_id, shipment_id=shipment.id, status=shipment.status, description=text
        )
    )
    record_event(
        session,
        tenant_id,
        "shipment.assigned",
        str(shipment.id),
        {
            "number": shipment.number,
            "driver_id": str(driver.id) if driver else None,
            "vehicle_id": str(vehicle.id) if vehicle else None,
            "from": before,
            "to": shipment.status,
        },
    )
    await session.commit()
    await session.refresh(shipment, ["events"])
    return shipment


def today_in(_: datetime | None = None) -> date:
    return utcnow().date()
