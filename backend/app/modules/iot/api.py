"""IoT API: devices (admins add and retire them; operators put them on shipments), the ingest
endpoint devices post readings to with their own key, and each shipment's sensor record."""

import uuid
from collections.abc import AsyncIterator
from datetime import datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_control_session, open_tenant_session, utcnow
from app.core.files import PDF, file_route
from app.core.outbox import record_event
from app.core.ratelimit import api_quota
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.identity.models import ADMIN_ROLES, OPERATOR_ROLES
from app.modules.iot import service as iot
from app.modules.iot.models import Device
from app.modules.iot.pdf import LogInput, temperature_log_pdf
from app.modules.shipments import service as shipments
from app.modules.shipments.models import Shipment
from app.modules.workspace.service import get_profile

admin_only = require_role(ADMIN_ROLES)
operators_only = require_role(OPERATOR_ROLES)
devices_router = APIRouter(prefix="/v1/iot/devices", tags=["iot"])
ingest_router = APIRouter(prefix="/v1/iot", tags=["iot"])
shipment_router = APIRouter(prefix="/v1/shipments", tags=["iot"])

INGEST_PER_MINUTE = 120  # per device
_device_bearer = HTTPBearer(auto_error=False, description="A device key (lwd_...)")


# ---------------------------------------------------------------- schemas


class DeviceIn(BaseModel):
    name: str = Field(min_length=1, max_length=120, description="e.g. 'Reefer 12 logger'")
    serial: str = Field(default="", max_length=80)
    model: str = Field(default="", max_length=80, description="Maker and model, for people")


class DeviceOut(BaseModel):
    id: uuid.UUID
    name: str
    serial: str
    model: str
    key_prefix: str
    is_active: bool
    shipment_id: uuid.UUID | None
    shipment_number: str
    last_seen_at: datetime | None
    last_temperature_c: Decimal | None
    last_battery_pct: int | None
    offline_since: datetime | None = Field(
        description="Set when the sensor stopped reporting on a moving shipment; null otherwise"
    )
    low_battery: bool = Field(description="At or below the company's low-battery level")
    created_at: datetime


class DeviceCreated(DeviceOut):
    key: str = Field(description="Shown once: the device sends it as Authorization: Bearer <key>")


class AlertSettings(BaseModel):
    offline_minutes: int = Field(
        ge=10,
        le=1440,
        description="A sensor on a moving shipment with no reading for this long is offline",
    )
    low_battery_pct: int = Field(ge=5, le=50, description="Battery at or below this is low")


class AssignIn(BaseModel):
    shipment_id: uuid.UUID | None = Field(description="null takes the device off its shipment")


class ReadingIn(BaseModel):
    recorded_at: datetime = Field(description="When the device measured it (ISO 8601 with a zone)")
    temperature_c: Decimal | None = Field(default=None, ge=-90, le=150)
    humidity_pct: Decimal | None = Field(default=None, ge=0, le=100)
    lat: float | None = Field(default=None, ge=-90, le=90, allow_inf_nan=False)
    lon: float | None = Field(default=None, ge=-180, le=180, allow_inf_nan=False)
    battery_pct: int | None = Field(default=None, ge=0, le=100)
    shock_g: Decimal | None = Field(default=None, ge=0, le=1000)
    door_open: bool | None = None

    @model_validator(mode="after")
    def _zoned(self) -> "ReadingIn":
        if self.recorded_at.tzinfo is None:
            raise ValueError("recorded_at needs a time zone, e.g. 2026-12-03T14:05:00Z")
        if (self.lat is None) != (self.lon is None):
            raise ValueError("Send lat and lon together")
        return self


class ReadingsIn(BaseModel):
    readings: list[ReadingIn] = Field(min_length=1, max_length=iot.MAX_BATCH)


class IngestOut(BaseModel):
    accepted: int
    duplicates: int = Field(description="Already received (same device and time): ignored")
    excursions_opened: int


class RangeIn(BaseModel):
    min_c: Decimal | None = Field(default=None, ge=-90, le=150)
    max_c: Decimal | None = Field(default=None, ge=-90, le=150)

    @model_validator(mode="after")
    def _order(self) -> "RangeIn":
        if self.min_c is not None and self.max_c is not None and self.min_c >= self.max_c:
            raise ValueError("min_c must be below max_c")
        return self


class PointOut(BaseModel):
    at: datetime
    temperature_c: Decimal | None
    humidity_pct: Decimal | None
    device_id: uuid.UUID


class ExcursionOut(BaseModel):
    id: uuid.UUID
    device_id: uuid.UUID
    direction: str = Field(description="high: too warm; low: too cold")
    limit_c: Decimal
    worst_c: Decimal
    started_at: datetime
    ended_at: datetime | None = Field(description="null: still out of range")


class SensorRecordOut(BaseModel):
    min_c: Decimal | None = Field(description="The shipment's range")
    max_c: Decimal | None
    devices: list[DeviceOut]
    readings: int
    lowest_c: Decimal | None
    highest_c: Decimal | None
    average_c: Decimal | None
    in_range_pct: float | None
    minutes_out_of_range: int
    excursions: list[ExcursionOut]
    points: list[PointOut] = Field(
        description="Up to 400 readings for a chart (shared between the sensors), oldest first"
    )


# ---------------------------------------------------------------- helpers


async def _devices_out(
    session: AsyncSession, t: uuid.UUID, devices: list[Device]
) -> list[DeviceOut]:
    ids = {d.shipment_id for d in devices if d.shipment_id}
    numbers = {}
    if ids:
        rows = await session.execute(
            select(Shipment.id, Shipment.number).where(Shipment.id.in_(ids))
        )
        numbers = dict(rows.all())
    return [
        DeviceOut(
            id=d.id,
            name=d.name,
            serial=d.serial,
            model=d.model,
            key_prefix=d.key_prefix,
            is_active=d.is_active,
            shipment_id=d.shipment_id,
            shipment_number=numbers.get(d.shipment_id, "") if d.shipment_id else "",
            last_seen_at=d.last_seen_at,
            last_temperature_c=d.last_temperature_c,
            last_battery_pct=d.last_battery_pct,
            offline_since=d.offline_since,
            low_battery=d.low_battery_since is not None,
            created_at=d.created_at,
        )
        for d in devices
    ]


async def _device_session(
    request: Request,
    creds: HTTPAuthorizationCredentials | None = Depends(_device_bearer),
    control: AsyncSession = Depends(get_control_session),
) -> AsyncIterator[tuple[AsyncSession, uuid.UUID, Device]]:
    """A device posting readings: its key -> its company database and the device."""
    from app.modules.identity.provisioning import tenant_db_for

    if creds is None or not creds.credentials.startswith(iot.KEY_PREFIX):
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED, "Send the device key as Authorization: Bearer lwd_..."
        )
    key = await iot.resolve_key(control, creds.credentials)
    if key is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Device key not recognised or revoked")
    count, reset = await api_quota.hit(f"device:{key.device_id}")
    if count > INGEST_PER_MINUTE:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            f"A device may post {INGEST_PER_MINUTE} times a minute: batch readings instead",
            headers={"Retry-After": str(max(1, reset))},
        )
    async with open_tenant_session(await tenant_db_for(control, key.tenant_id)) as session:
        device = await session.get(Device, key.device_id)
        if device is None:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "This device no longer exists")
        yield session, key.tenant_id, device


# ---------------------------------------------------------------- ingest


@ingest_router.post("/readings", response_model=IngestOut)
async def post_readings(body: ReadingsIn, ctx=Depends(_device_session)):
    """For devices and gateways: post up to 500 readings at once with the device's key. Sending
    a reading twice is harmless (same device and time: ignored)."""
    session, t, device = ctx
    r = await iot.ingest(session, t, device, [iot.In(**x.model_dump()) for x in body.readings])
    return IngestOut(
        accepted=r.accepted, duplicates=r.duplicates, excursions_opened=r.excursions_opened
    )


# ---------------------------------------------------------------- devices


@devices_router.get("", response_model=list[DeviceOut])
async def list_devices(
    include_retired: bool = False,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    q = select(Device).where(Device.tenant_id == tenant.tenant_id)
    if not include_retired:
        q = q.where(Device.is_active.is_(True))
    return await _devices_out(
        session, tenant.tenant_id, list(await session.scalars(q.order_by(Device.name)))
    )


@devices_router.get("/alert-settings", response_model=AlertSettings)
async def get_alert_settings(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """When a sensor counts as offline and its battery as low (emails: Sensor alerts)."""
    minutes, pct = await iot.alert_levels(session, tenant.tenant_id)
    return AlertSettings(offline_minutes=minutes, low_battery_pct=pct)


@devices_router.put("/alert-settings", response_model=AlertSettings)
async def put_alert_settings(
    body: AlertSettings,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    p = await get_profile(session, tenant.tenant_id)
    p.sensor_offline_minutes = body.offline_minutes
    p.sensor_low_battery_pct = body.low_battery_pct
    record_event(
        session, tenant.tenant_id, "device.alert_settings_changed", "iot", body.model_dump()
    )
    await session.commit()
    return body


@devices_router.post("", response_model=DeviceCreated, status_code=201)
async def add_device(
    body: DeviceIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    d, key = await iot.create_device(session, control, tenant.tenant_id, **body.model_dump())
    out = (await _devices_out(session, tenant.tenant_id, [d]))[0]
    return DeviceCreated(**out.model_dump(), key=key)


@devices_router.put("/{device_id}/shipment", response_model=DeviceOut)
async def assign_device(
    device_id: uuid.UUID,
    body: AssignIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    d = await iot.get_device(session, tenant.tenant_id, device_id)
    await iot.assign(session, tenant.tenant_id, d, body.shipment_id)
    return (await _devices_out(session, tenant.tenant_id, [d]))[0]


@devices_router.post("/{device_id}/rotate-key", response_model=DeviceCreated)
async def rotate_key(
    device_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """A new key; the old one stops working at once."""
    d = await iot.get_device(session, tenant.tenant_id, device_id)
    key = await iot.rotate_key(session, control, tenant.tenant_id, d)
    out = (await _devices_out(session, tenant.tenant_id, [d]))[0]
    return DeviceCreated(**out.model_dump(), key=key)


@devices_router.delete("/{device_id}", response_model=DeviceOut)
async def retire_device(
    device_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Retires the device (its key stops working); its readings stay with their shipments."""
    d = await iot.get_device(session, tenant.tenant_id, device_id)
    await iot.retire(session, control, tenant.tenant_id, d)
    return (await _devices_out(session, tenant.tenant_id, [d]))[0]


# ---------------------------------------------------------------- a shipment's sensors


async def _record(session: AsyncSession, t: uuid.UUID, s: Shipment) -> SensorRecordOut:
    summary, rows = await iot.summary(session, s)
    devices = list(
        await session.scalars(
            select(Device).where(Device.tenant_id == t, Device.shipment_id == s.id)
        )
    )
    return SensorRecordOut(
        min_c=s.temp_min_c,
        max_c=s.temp_max_c,
        devices=await _devices_out(session, t, devices),
        readings=summary.readings,
        lowest_c=summary.min_c,
        highest_c=summary.max_c,
        average_c=summary.avg_c,
        in_range_pct=summary.in_range_pct,
        minutes_out_of_range=summary.minutes_out,
        excursions=[
            ExcursionOut(
                id=e.id,
                device_id=e.device_id,
                direction=e.direction,
                limit_c=e.limit_c,
                worst_c=e.worst_c,
                started_at=e.started_at,
                ended_at=e.ended_at,
            )
            for e in summary.excursions
        ],
        points=[
            PointOut(
                at=r.recorded_at,
                temperature_c=r.temperature_c,
                humidity_pct=r.humidity_pct,
                device_id=r.device_id,
            )
            for r in iot.downsample_per_device(rows)
        ],
    )


@shipment_router.get("/{shipment_id}/sensors", response_model=SensorRecordOut)
async def shipment_sensors(
    shipment_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """The shipment's temperature range, its sensors, their readings and any excursions."""
    s = await shipments.get_shipment(session, tenant.tenant_id, shipment_id)
    return await _record(session, tenant.tenant_id, s)


def _place(name: str, city: str, region: str) -> str:
    return ", ".join(x for x in (name, f"{city} {region}".strip()) if x)


async def temperature_log(
    session: AsyncSession, control: AsyncSession, t: uuid.UUID, s: Shipment
) -> tuple[bytes, str]:
    """The shipment's temperature log as a PDF, and its file name."""
    from app.modules.crm.queries import customer_names
    from app.modules.identity.models import Organization
    from app.modules.workspace.notify import company_zone

    summary, rows = await iot.summary(session, s)
    ids = {r.device_id for r in rows} | set(
        await session.scalars(select(Device.id).where(Device.shipment_id == s.id))
    )
    devices = (
        {d.id: d for d in await session.scalars(select(Device).where(Device.id.in_(ids)))}
        if ids
        else {}
    )
    profile = await get_profile(session, t)
    zone = company_zone(profile)
    company = profile.sender_name or (await control.get(Organization, t)).name  # type: ignore[union-attr]
    customer = (await customer_names(session, t, {s.customer_id})).get(s.customer_id, "")
    data = temperature_log_pdf(
        LogInput(
            company=company,
            number=s.number,
            customer=customer,
            reference=s.customer_reference,
            origin=_place(s.origin_name, s.origin_city, s.origin_region),
            destination=_place(s.destination_name, s.destination_city, s.destination_region),
            carrier=s.carrier,
            tracking_number=s.tracking_number,
            status=str(s.status),
            min_c=s.temp_min_c,
            max_c=s.temp_max_c,
            readings=rows,
            excursions=summary.excursions,
            devices=devices,
            zone=zone,
            zone_name=str(zone),
            unit="F" if profile.temperature_unit == "F" else "C",
            generated_at=utcnow(),
            in_range_pct=summary.in_range_pct,
            minutes_out=summary.minutes_out,
            lowest_c=summary.min_c,
            highest_c=summary.max_c,
            average_c=summary.avg_c,
        )
    )
    return data, f"temperature-log-{s.number}.pdf"


@shipment_router.get("/{shipment_id}/temperature-log", **file_route(PDF))
async def download_temperature_log(
    shipment_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
) -> Response:
    """The shipment's cold-chain record as a PDF: the range and whether it was kept, a chart,
    the sensors, any excursions and every reading. Times are in the company's time zone and
    temperatures in its unit."""
    s = await shipments.get_shipment(session, tenant.tenant_id, shipment_id)
    data, filename = await temperature_log(session, control, tenant.tenant_id, s)
    return Response(
        data,
        media_type=PDF,
        headers={
            "Content-Disposition": f'inline; filename="{filename}"',
            "Cache-Control": "private, no-store",
        },
    )


@shipment_router.put("/{shipment_id}/temperature-range", response_model=SensorRecordOut)
async def set_range(
    shipment_id: uuid.UUID,
    body: RangeIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """The temperature the goods must stay within (either bound may be left open; both null
    removes the range). Readings already received are checked again against the new range:
    excursions are rebuilt, the shipment's risk follows, and its timeline says what changed."""
    s = await shipments.get_shipment(session, tenant.tenant_id, shipment_id)
    new = (_same(body.min_c), _same(body.max_c))
    if new != (_same(s.temp_min_c), _same(s.temp_max_c)):
        s.temp_min_c, s.temp_max_c = body.min_c, body.max_c
        await session.flush()
        await iot.recheck(session, tenant.tenant_id, s)
        await session.refresh(s)
    return await _record(session, tenant.tenant_id, s)


def _same(v: Decimal | None) -> Decimal | None:
    return None if v is None else Decimal(v).quantize(Decimal("0.01"))


ROUTERS = [ingest_router, devices_router, shipment_router]
