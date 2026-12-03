"""Devices, their ingest keys, readings, and temperature excursions.

An excursion opens on the first reading outside a shipment's range: the shipment's risk goes
high (risk_source "sensor", which predictions never lower), its timeline gets an entry, and a
`shipment.temperature_excursion` event goes out (webhooks). It closes on the next reading back
inside the range; the worst temperature and its duration are kept as the compliance record.
"""

import hashlib
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.modules.iot.models import Device, DeviceKey, Excursion, Reading
from app.modules.shipments.models import RiskLevel, Shipment, ShipmentEvent, ShipmentStatus

KEY_PREFIX = "lwd_"
SENSOR_EVENT = "sensor:"  # external_key prefix of timeline entries written by sensors
MAX_BATCH = 500
MAX_AGE = timedelta(days=30)  # older readings are refused
MAX_AHEAD = timedelta(minutes=10)  # device clocks drift a little; the future doesn't happen
ACTIVE = {
    ShipmentStatus.DRAFT,
    ShipmentStatus.BOOKED,
    ShipmentStatus.ASSIGNED,
    ShipmentStatus.PICKED_UP,
    ShipmentStatus.IN_TRANSIT,
    ShipmentStatus.OUT_FOR_DELIVERY,
}


def hash_key(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def new_key() -> str:
    return KEY_PREFIX + secrets.token_urlsafe(32)


# ---------------------------------------------------------------- devices


async def get_device(session: AsyncSession, t: uuid.UUID, device_id: uuid.UUID) -> Device:
    d = await session.scalar(select(Device).where(Device.tenant_id == t, Device.id == device_id))
    if d is None:
        raise NotFound("Device not found")
    return d


async def create_device(
    session: AsyncSession,
    control: AsyncSession,
    t: uuid.UUID,
    *,
    name: str,
    serial: str,
    model: str,
) -> tuple[Device, str]:
    secret = new_key()
    d = Device(
        tenant_id=t,
        name=name.strip(),
        serial=serial.strip(),
        model=model.strip(),
        key_prefix=secret[:12],
    )
    session.add(d)
    await session.flush()
    control.add(DeviceKey(tenant_id=t, device_id=d.id, secret_hash=hash_key(secret)))
    await control.commit()
    record_event(session, t, "device.added", str(d.id), {"name": d.name})
    await session.commit()
    return d, secret


async def rotate_key(session: AsyncSession, control: AsyncSession, t: uuid.UUID, d: Device) -> str:
    await _revoke(control, t, d.id)
    secret = new_key()
    control.add(DeviceKey(tenant_id=t, device_id=d.id, secret_hash=hash_key(secret)))
    await control.commit()
    d.key_prefix = secret[:12]
    await session.commit()
    return secret


async def _revoke(control: AsyncSession, t: uuid.UUID, device_id: uuid.UUID) -> None:
    for k in await control.scalars(
        select(DeviceKey).where(
            DeviceKey.tenant_id == t,
            DeviceKey.device_id == device_id,
            DeviceKey.revoked_at.is_(None),
        )
    ):
        k.revoked_at = utcnow()


async def retire(session: AsyncSession, control: AsyncSession, t: uuid.UUID, d: Device) -> None:
    """Stops the device: its key no longer works; its readings stay with their shipments."""
    await _revoke(control, t, d.id)
    await control.commit()
    d.is_active = False
    d.shipment_id = None
    await session.commit()


async def assign(
    session: AsyncSession, t: uuid.UUID, d: Device, shipment_id: uuid.UUID | None
) -> Device:
    """Puts the device with a shipment (its readings count for it) or takes it off."""
    if shipment_id is not None:
        s = await session.scalar(
            select(Shipment).where(Shipment.tenant_id == t, Shipment.id == shipment_id)
        )
        if s is None:
            raise NotFound("Shipment not found")
        if s.status not in ACTIVE:
            raise DomainError(f"Shipment {s.number} is {s.status}: a sensor can't join it now")
    d.shipment_id = shipment_id
    await session.commit()
    return d


async def resolve_key(control: AsyncSession, secret: str) -> DeviceKey | None:
    return await control.scalar(
        select(DeviceKey).where(
            DeviceKey.secret_hash == hash_key(secret), DeviceKey.revoked_at.is_(None)
        )
    )


# ---------------------------------------------------------------- readings


@dataclass
class In:
    recorded_at: datetime
    temperature_c: Decimal | None = None
    humidity_pct: Decimal | None = None
    lat: float | None = None
    lon: float | None = None
    battery_pct: int | None = None
    shock_g: Decimal | None = None
    door_open: bool | None = None


@dataclass
class IngestResult:
    accepted: int
    duplicates: int
    excursions_opened: int


def _outside(s: Shipment, temp: Decimal) -> tuple[str, Decimal] | None:
    if s.temp_max_c is not None and temp > s.temp_max_c:
        return "high", Decimal(s.temp_max_c)
    if s.temp_min_c is not None and temp < s.temp_min_c:
        return "low", Decimal(s.temp_min_c)
    return None


async def ingest(
    session: AsyncSession, t: uuid.UUID, d: Device, readings: list[In]
) -> IngestResult:
    if not d.is_active:
        raise DomainError("This device is retired")
    if not readings:
        raise DomainError("Send at least one reading")
    if len(readings) > MAX_BATCH:
        raise DomainError(f"Send at most {MAX_BATCH} readings at a time")
    now = utcnow()
    for r in readings:
        if r.recorded_at > now + MAX_AHEAD:
            raise DomainError(
                f"recorded_at {r.recorded_at.isoformat()} is in the future: check the device clock"
            )
        if r.recorded_at < now - MAX_AGE:
            raise DomainError("Readings older than 30 days aren't accepted")
    readings = sorted(readings, key=lambda r: r.recorded_at)
    existing = set(
        await session.scalars(
            select(Reading.recorded_at).where(
                Reading.device_id == d.id,
                Reading.recorded_at.in_([r.recorded_at for r in readings]),
            )
        )
    )
    shipment = await session.get(Shipment, d.shipment_id) if d.shipment_id else None
    if shipment is not None and shipment.status not in ACTIVE:
        shipment = None  # delivered or cancelled: readings no longer belong to it
    accepted = dupes = opened = 0
    seen: set[datetime] = set()
    for r in readings:
        if r.recorded_at in existing or r.recorded_at in seen:
            dupes += 1
            continue
        seen.add(r.recorded_at)
        session.add(
            Reading(
                tenant_id=t,
                device_id=d.id,
                shipment_id=shipment.id if shipment else None,
                recorded_at=r.recorded_at,
                received_at=now,
                temperature_c=r.temperature_c,
                humidity_pct=r.humidity_pct,
                lat=r.lat,
                lon=r.lon,
                battery_pct=r.battery_pct,
                shock_g=r.shock_g,
                door_open=r.door_open,
            )
        )
        accepted += 1
        if shipment is not None and r.temperature_c is not None:
            opened += await _track_excursion(session, t, shipment, d, r)
    last = readings[-1]
    if d.last_seen_at is None or last.recorded_at >= d.last_seen_at:
        d.last_seen_at = last.recorded_at
        if last.temperature_c is not None:
            d.last_temperature_c = last.temperature_c
        if last.battery_pct is not None:
            d.last_battery_pct = last.battery_pct
    try:
        await session.commit()
    except IntegrityError as exc:  # the same readings sent twice at the same moment
        await session.rollback()
        raise DomainError("Some of these readings were just received: send them again") from exc
    return IngestResult(accepted=accepted, duplicates=dupes, excursions_opened=opened)


async def _track_excursion(
    session: AsyncSession, t: uuid.UUID, s: Shipment, d: Device, r: In
) -> int:
    temp = Decimal(r.temperature_c).quantize(Decimal("0.01"))  # type: ignore[arg-type]
    current = await session.scalar(
        select(Excursion).where(
            Excursion.shipment_id == s.id, Excursion.device_id == d.id, Excursion.ended_at.is_(None)
        )
    )
    out = _outside(s, temp)
    if out is None:
        if current is not None:
            current.ended_at = r.recorded_at
        return 0
    direction, limit = out
    if current is not None and current.direction == direction:
        current.worst_c = (
            max(current.worst_c, temp) if direction == "high" else min(current.worst_c, temp)
        )
        return 0
    if current is not None:  # swung from too warm to too cold (or back)
        current.ended_at = r.recorded_at
    excursion_id = uuid.uuid4()
    session.add(
        Excursion(
            id=excursion_id,
            tenant_id=t,
            shipment_id=s.id,
            device_id=d.id,
            direction=direction,
            limit_c=limit,
            worst_c=temp,
            started_at=r.recorded_at,
        )
    )
    s.risk_level = RiskLevel.HIGH
    s.risk_source = "sensor"
    word = "above" if direction == "high" else "below"
    session.add(
        ShipmentEvent(
            tenant_id=t,
            shipment_id=s.id,
            status=s.status,
            description=f"Temperature {temp} °C, {word} the {limit} °C limit · {d.name}"[:300],
            occurred_at=r.recorded_at,
            external_key=f"{SENSOR_EVENT}{excursion_id}",  # kept off the public tracking page
        )
    )
    record_event(
        session,
        t,
        "shipment.temperature_excursion",
        str(s.id),
        {
            "number": s.number,
            "device": d.name,
            "temperature_c": str(temp),
            "limit_c": str(limit),
            "direction": direction,
            "recorded_at": r.recorded_at.isoformat(),
        },
    )
    await session.flush()
    return 1


# ---------------------------------------------------------------- a shipment's record


@dataclass
class Summary:
    readings: int
    min_c: Decimal | None
    max_c: Decimal | None
    avg_c: Decimal | None
    in_range_pct: float | None  # share of temperature readings inside the range
    minutes_out: int  # total time outside the range (open excursions count up to now)
    excursions: list[Excursion]


async def summary(session: AsyncSession, s: Shipment) -> tuple[Summary, list[Reading]]:
    rows = list(
        await session.scalars(
            select(Reading).where(Reading.shipment_id == s.id).order_by(Reading.recorded_at)
        )
    )
    temps = [Decimal(r.temperature_c) for r in rows if r.temperature_c is not None]
    excursions = list(
        await session.scalars(
            select(Excursion).where(Excursion.shipment_id == s.id).order_by(Excursion.started_at)
        )
    )
    now = utcnow()
    minutes = sum(
        int(((e.ended_at or now) - e.started_at).total_seconds() // 60) for e in excursions
    )
    in_range = None
    if temps and (s.temp_min_c is not None or s.temp_max_c is not None):
        ok = [x for x in temps if _outside(s, x) is None]
        in_range = round(len(ok) / len(temps), 4)
    return (
        Summary(
            readings=len(rows),
            min_c=min(temps) if temps else None,
            max_c=max(temps) if temps else None,
            avg_c=(sum(temps) / len(temps)).quantize(Decimal("0.01")) if temps else None,
            in_range_pct=in_range,
            minutes_out=minutes,
            excursions=excursions,
        ),
        rows,
    )


def downsample(rows: list[Reading], points: int = 400) -> list[Reading]:
    """At most `points` readings for a chart, evenly spread, always keeping the first and last."""
    if len(rows) <= points:
        return rows
    step = len(rows) / points
    picked = [rows[int(i * step)] for i in range(points)]
    if picked[-1] is not rows[-1]:
        picked[-1] = rows[-1]
    return picked
