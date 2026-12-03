"""Devices, their ingest keys, readings, and temperature excursions.

An excursion opens on the first reading outside a shipment's range: the shipment's risk goes
high (risk_source "sensor", which predictions never lower), its timeline gets an entry, and a
`shipment.temperature_excursion` event goes out (webhooks). It closes on the next reading back
inside the range; the worst temperature and its duration are kept as the compliance record.

A new range (`recheck`) rebuilds the excursions from every reading already received, so the
record, the exceptions list and the temperature log never mix two ranges.

Device health: a sensor riding with a moving shipment that sends nothing for the company's
limit (default an hour) is marked offline by `check_devices` (the worker runs it every few
minutes): the shipment's timeline gets an entry and `device.offline` goes out. Its next reading
clears it (`device.online`). A reading at or below the low-battery level (default 20%) sends
`device.low_battery` once; it's cleared when the battery is back 10 points above that level.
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
from app.modules.workspace.models import CompanyProfile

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
MOVING = {ShipmentStatus.PICKED_UP, ShipmentStatus.IN_TRANSIT, ShipmentStatus.OUT_FOR_DELIVERY}
DEFAULT_OFFLINE_MINUTES = 60
DEFAULT_LOW_BATTERY_PCT = 20
BATTERY_RECOVERED = 10  # points above the low level that count as charged (no flapping)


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
    d.offline_since = d.low_battery_since = None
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
    if shipment_id != d.shipment_id:
        d.assigned_at = utcnow() if shipment_id else None
        d.offline_since = None  # a new trip: its clock starts now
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
            await _check_battery(session, t, d, shipment)
    if accepted and d.offline_since is not None:
        await _back_online(session, t, d, shipment)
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


# ---------------------------------------------------------------- a new range


@dataclass
class Recheck:
    readings: int  # temperature readings checked
    before: int  # excursions under the old range
    after: int  # excursions under the new one
    minutes_out: int


def _c(v: Decimal | None) -> str:
    return "open" if v is None else f"{Decimal(v):.1f} °C"


async def recheck(session: AsyncSession, t: uuid.UUID, s: Shipment) -> Recheck:
    """Rebuilds the shipment's excursions from every reading it has, against its current range
    (the caller has just changed it), and commits. The shipment's risk follows, its timeline
    says what the readings so far show, and if the goods are out of range right now (and
    weren't before) the usual out-of-range alert goes out. Past excursions found this way are
    recorded but not alerted: the person who changed the range sees them at once."""
    old = list(await session.scalars(select(Excursion).where(Excursion.shipment_id == s.id)))
    was_open = any(e.ended_at is None for e in old)
    for e in old:
        await session.delete(e)
    await session.flush()
    rows = list(
        await session.scalars(
            select(Reading)
            .where(Reading.shipment_id == s.id, Reading.temperature_c.is_not(None))
            .order_by(Reading.device_id, Reading.recorded_at)
        )
    )
    made: list[Excursion] = []
    current: Excursion | None = None
    last_device = None
    last_reading: dict[uuid.UUID, Reading] = {}
    for r in rows:
        if r.device_id != last_device:
            current, last_device = None, r.device_id
        last_reading[r.device_id] = r
        temp = Decimal(r.temperature_c).quantize(Decimal("0.01"))
        out = _outside(s, temp)
        if out is None:
            if current is not None:
                current.ended_at = r.recorded_at
                current = None
            continue
        direction, limit = out
        if current is not None and current.direction == direction:
            current.worst_c = (
                max(current.worst_c, temp) if direction == "high" else min(current.worst_c, temp)
            )
            continue
        if current is not None:  # swung from too warm to too cold (or back)
            current.ended_at = r.recorded_at
        current = Excursion(
            tenant_id=t,
            shipment_id=s.id,
            device_id=r.device_id,
            direction=direction,
            limit_c=limit,
            worst_c=temp,
            started_at=r.recorded_at,
        )
        made.append(current)
    session.add_all(made)
    now = utcnow()
    minutes = sum(int(((e.ended_at or now) - e.started_at).total_seconds() // 60) for e in made)

    # The shipment's risk: high while its readings show an excursion; otherwise back to what
    # the predictions say (they never lower a sensor's high risk themselves).
    if made:
        s.risk_level, s.risk_source = RiskLevel.HIGH, "sensor"
    elif s.risk_source == "sensor":
        from app.modules.predictions.scoring import risk_for

        if s.late_probability is not None:
            s.risk_level, s.risk_source = risk_for(Decimal(s.late_probability)), "model"
        else:
            s.risk_level, s.risk_source = RiskLevel.LOW, "rules"

    ranged = s.temp_min_c is not None or s.temp_max_c is not None
    if not ranged:
        result = "no range now, so nothing is checked"
    elif not rows:
        result = "no readings yet"
    elif made:
        n = len(made)
        result = (
            f"{n} excursion{'s' if n != 1 else ''} in the {len(rows)} readings so far "
            f"({minutes} min out of range)"
        )
    else:
        result = f"all {len(rows)} readings so far are within it"
    span = f"{_c(s.temp_min_c)} to {_c(s.temp_max_c)}"
    session.add(
        _timeline(
            t,
            s,
            f"Temperature range set to {span}: {result}" if ranged else f"Range removed: {result}",
            "range",
        )
    )
    record_event(
        session,
        t,
        "shipment.temperature_range_changed",
        str(s.id),
        {
            "number": s.number,
            "min_c": None if s.temp_min_c is None else str(s.temp_min_c),
            "max_c": None if s.temp_max_c is None else str(s.temp_max_c),
            "readings": len(rows),
            "excursions_before": len(old),
            "excursions": len(made),
            "minutes_out": minutes,
        },
    )
    still_out = [e for e in made if e.ended_at is None]
    if still_out and not was_open:
        e = still_out[-1]
        r = last_reading[e.device_id]
        device = await session.get(Device, e.device_id)
        record_event(
            session,
            t,
            "shipment.temperature_excursion",
            str(s.id),
            {
                "number": s.number,
                "device": device.name if device else "A sensor",
                "temperature_c": str(Decimal(r.temperature_c).quantize(Decimal("0.01"))),
                "limit_c": str(e.limit_c),
                "direction": e.direction,
                "recorded_at": r.recorded_at.isoformat(),
            },
        )
    await session.commit()
    return Recheck(readings=len(rows), before=len(old), after=len(made), minutes_out=minutes)


# ---------------------------------------------------------------- device health


async def alert_levels(session: AsyncSession, t: uuid.UUID) -> tuple[int, int]:
    """(minutes without a reading that count as offline, battery % that counts as low)."""
    row = (
        await session.execute(
            select(
                CompanyProfile.sensor_offline_minutes, CompanyProfile.sensor_low_battery_pct
            ).where(CompanyProfile.tenant_id == t)
        )
    ).first()
    if row is None:
        return DEFAULT_OFFLINE_MINUTES, DEFAULT_LOW_BATTERY_PCT
    return int(row[0]), int(row[1])


def _timeline(t: uuid.UUID, s: Shipment, text: str, kind: str) -> ShipmentEvent:
    """A device-health entry on the shipment's timeline (kind: offline, online, battery)."""
    return ShipmentEvent(
        tenant_id=t,
        shipment_id=s.id,
        status=s.status,
        description=text[:300],
        occurred_at=utcnow(),
        # sensor:<kind>:<32 hex> stays well inside the 80-character column; kept off the
        # public tracking page like every sensor entry.
        external_key=f"{SENSOR_EVENT}{kind}:{uuid.uuid4().hex}",
    )


async def _check_battery(
    session: AsyncSession, t: uuid.UUID, d: Device, shipment: Shipment | None
) -> None:
    pct = d.last_battery_pct
    if pct is None:
        return
    _, low = await alert_levels(session, t)
    if d.low_battery_since is not None:
        if pct >= low + BATTERY_RECOVERED:
            d.low_battery_since = None  # charged or swapped
        return
    if pct > low:
        return
    d.low_battery_since = utcnow()
    if shipment is not None:
        session.add(
            _timeline(
                t,
                shipment,
                f"Sensor battery low: {pct}% · {d.name}",
                "battery",
            )
        )
    record_event(
        session,
        t,
        "device.low_battery",
        str(d.id),
        {
            "device": d.name,
            "battery_pct": pct,
            "shipment_id": str(shipment.id) if shipment else "",
            "number": shipment.number if shipment else "",
        },
    )


async def _back_online(
    session: AsyncSession, t: uuid.UUID, d: Device, shipment: Shipment | None
) -> None:
    went = d.offline_since
    d.offline_since = None
    if shipment is not None:
        session.add(_timeline(t, shipment, f"Sensor reporting again · {d.name}", "online"))
    record_event(
        session,
        t,
        "device.online",
        str(d.id),
        {
            "device": d.name,
            "offline_since": went.isoformat() if went else "",
            "shipment_id": str(shipment.id) if shipment else "",
            "number": shipment.number if shipment else "",
        },
    )


async def check_devices(session: AsyncSession, t: uuid.UUID | None = None) -> int:
    """Marks sensors on moving shipments that have gone quiet past the company's limit as
    offline, once each (until their next reading). Returns how many went offline. Without a
    company, checks every company with sensors in this database (the worker's way)."""
    if t is None:
        tenants = await session.scalars(
            select(Device.tenant_id).where(Device.shipment_id.is_not(None)).distinct()
        )
        return sum([await check_devices(session, x) for x in list(tenants)])
    minutes, _ = await alert_levels(session, t)
    now = utcnow()
    limit = timedelta(minutes=minutes)
    rows = (
        await session.execute(
            select(Device, Shipment)
            .join(Shipment, Shipment.id == Device.shipment_id)
            .where(
                Device.tenant_id == t,
                Device.is_active.is_(True),
                Device.offline_since.is_(None),
                Shipment.status.in_(MOVING),
            )
        )
    ).all()
    gone = 0
    for d, s in rows:
        joined = d.assigned_at or d.created_at  # assigned before this was tracked: created
        heard = max(d.last_seen_at, joined) if d.last_seen_at else joined
        if now - heard < limit:
            continue
        d.offline_since = now
        quiet = int((now - heard).total_seconds() // 60)
        text = (
            f"Sensor stopped reporting: no reading for {_duration(quiet)} · {d.name}"
            if d.last_seen_at is not None
            else f"Sensor hasn't reported since it joined this shipment "
            f"({_duration(quiet)} ago) · {d.name}"
        )
        session.add(_timeline(t, s, text, "offline"))
        record_event(
            session,
            t,
            "device.offline",
            str(d.id),
            {
                "device": d.name,
                "minutes": quiet,
                "last_seen_at": d.last_seen_at.isoformat() if d.last_seen_at else "",
                "shipment_id": str(s.id),
                "number": s.number,
            },
        )
        gone += 1
    if gone:
        await session.commit()
    return gone


def _duration(minutes: int) -> str:
    if minutes < 120:
        return f"{minutes} min"
    hours = minutes // 60
    return f"{hours} h" if hours < 48 else f"{hours // 24} days"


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


def downsample_per_device(rows: list[Reading], points: int = 400) -> list[Reading]:
    """At most `points` readings for a chart, shared evenly between the sensors (so each keeps
    its own line), oldest first."""
    by_device: dict[uuid.UUID, list[Reading]] = {}
    for r in rows:
        by_device.setdefault(r.device_id, []).append(r)
    if not by_device:
        return []
    share = max(2, points // len(by_device))
    picked = [r for group in by_device.values() for r in downsample(group, share)]
    return sorted(picked, key=lambda r: r.recorded_at)


def downsample(rows: list[Reading], points: int = 400) -> list[Reading]:
    """At most `points` readings for a chart, evenly spread, always keeping the first and last."""
    if len(rows) <= points:
        return rows
    step = len(rows) / points
    picked = [rows[int(i * step)] for i in range(points)]
    if picked[-1] is not rows[-1]:
        picked[-1] = rows[-1]
    return picked
