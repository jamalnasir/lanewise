import uuid
from datetime import date, datetime
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.fleet import service
from app.modules.fleet.models import Driver, DutyStatus, Vehicle, VehicleStatus
from app.modules.identity.models import OPERATOR_ROLES
from app.modules.shipments import service as shipments
from app.modules.shipments.models import RiskLevel, Shipment, ShipmentStatus
from app.modules.shipments.schemas import ShipmentOut

operators_only = require_role(OPERATOR_ROLES)
drivers_router = APIRouter(prefix="/v1/drivers", tags=["fleet"])
vehicles_router = APIRouter(prefix="/v1/vehicles", tags=["fleet"])
assignment_router = APIRouter(prefix="/v1/shipments", tags=["fleet"])

DriverStatus = Literal["driving", "assigned", "available", "on_break", "off_duty"]


class ShipmentBrief(BaseModel):
    id: uuid.UUID
    number: str
    status: ShipmentStatus
    customer_id: uuid.UUID
    origin_city: str
    destination_city: str
    pickup_window_start: datetime
    delivery_window_end: datetime
    eta: datetime | None
    delay_minutes: int
    risk_level: RiskLevel
    route_label: str
    distance_mi: int


def _brief(s: Shipment | None) -> ShipmentBrief | None:
    return ShipmentBrief.model_validate(s, from_attributes=True) if s else None


class VehicleRef(BaseModel):
    id: uuid.UUID
    code: str
    kind: str


class DriverRef(BaseModel):
    id: uuid.UUID
    code: str
    name: str


# ---------------------------------------------------------------- drivers


class DriverIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(default="", max_length=30)
    email: EmailStr | Literal[""] = ""
    home_base: str = Field(default="", max_length=120)
    license_class: str = Field(default="", max_length=20)
    license_expires_on: date | None = None
    medical_expires_on: date | None = None
    hired_on: date | None = None
    duty_status: DutyStatus = DutyStatus.ON_DUTY
    vehicle_id: uuid.UUID | None = None
    notes: str = Field(default="", max_length=2000)


class DriverPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    phone: str | None = Field(default=None, max_length=30)
    email: EmailStr | Literal[""] | None = None
    home_base: str | None = Field(default=None, max_length=120)
    license_class: str | None = Field(default=None, max_length=20)
    license_expires_on: date | None = None
    medical_expires_on: date | None = None
    hired_on: date | None = None
    duty_status: DutyStatus | None = None
    vehicle_id: uuid.UUID | None = None
    notes: str | None = Field(default=None, max_length=2000)


class DriverOut(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    phone: str
    email: str
    home_base: str
    license_class: str
    license_expires_on: date | None
    medical_expires_on: date | None
    hired_on: date | None
    duty_status: DutyStatus
    status: DriverStatus
    vehicle: VehicleRef | None
    current_shipment: ShipmentBrief | None
    deliveries_30d: int
    on_time_30d: float | None
    alerts: list[str]
    notes: str


class DriverCounts(BaseModel):
    all: int = 0
    driving: int = 0
    assigned: int = 0
    available: int = 0
    on_break: int = 0
    off_duty: int = 0


class DriverPage(BaseModel):
    items: list[DriverOut]
    counts: DriverCounts
    on_time_30d: float | None
    deliveries_30d: int


class DriverDetail(DriverOut):
    recent_shipments: list[ShipmentOut]


def _driver_out(
    d: Driver, st: service.Stats, vehicles: dict[uuid.UUID, Vehicle], today: date
) -> DriverOut:
    v = vehicles.get(d.vehicle_id) if d.vehicle_id else None
    return DriverOut(
        id=d.id,
        code=d.code,
        name=d.name,
        phone=d.phone,
        email=d.email,
        home_base=d.home_base,
        license_class=d.license_class,
        license_expires_on=d.license_expires_on,
        medical_expires_on=d.medical_expires_on,
        hired_on=d.hired_on,
        duty_status=d.duty_status,
        status=service.driver_status(d, st.current),
        vehicle=VehicleRef(id=v.id, code=v.code, kind=v.kind) if v else None,
        current_shipment=_brief(st.current),
        deliveries_30d=st.deliveries_30d,
        on_time_30d=st.on_time_rate,
        alerts=service.driver_alerts(d, today),
        notes=d.notes,
    )


async def _vehicles(session: AsyncSession, tenant_id: uuid.UUID) -> dict[uuid.UUID, Vehicle]:
    return {v.id: v for v in await service.list_vehicles(session, tenant_id)}


@drivers_router.get("", response_model=DriverPage)
async def list_drivers(
    q: str | None = Query(default=None, max_length=100),
    status_filter: DriverStatus | None = Query(default=None, alias="status"),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    drivers = await service.list_drivers(session, tenant.tenant_id, q)
    stats = await service.driver_stats(session, tenant.tenant_id, [d.id for d in drivers])
    vehicles = await _vehicles(session, tenant.tenant_id)
    today = utcnow().date()
    items = [_driver_out(d, stats[d.id], vehicles, today) for d in drivers]
    counts = DriverCounts(all=len(items))
    for i in items:
        setattr(counts, i.status, getattr(counts, i.status) + 1)
    delivered = sum(stats[d.id].deliveries_30d for d in drivers)
    on_time = sum(stats[d.id].on_time_30d for d in drivers)
    return DriverPage(
        items=[i for i in items if status_filter is None or i.status == status_filter],
        counts=counts,
        on_time_30d=round(on_time / delivered, 3) if delivered else None,
        deliveries_30d=delivered,
    )


@drivers_router.post("", response_model=DriverOut, status_code=status.HTTP_201_CREATED)
async def create_driver(
    body: DriverIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    d = await service.create_driver(session, tenant.tenant_id, body.model_dump())
    return _driver_out(
        d, service.Stats(), await _vehicles(session, tenant.tenant_id), utcnow().date()
    )


@drivers_router.get("/{driver_id}", response_model=DriverDetail)
async def get_driver(
    driver_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    d = await service.get_driver(session, tenant.tenant_id, driver_id)
    st = (await service.driver_stats(session, tenant.tenant_id, [d.id], recent=10))[d.id]
    out = _driver_out(d, st, await _vehicles(session, tenant.tenant_id), utcnow().date())
    return DriverDetail(
        **out.model_dump(),
        recent_shipments=await shipments.to_out(session, tenant.tenant_id, st.recent),
    )


@drivers_router.patch("/{driver_id}", response_model=DriverOut)
async def update_driver(
    driver_id: uuid.UUID,
    body: DriverPatch,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    d = await service.get_driver(session, tenant.tenant_id, driver_id)
    d = await service.update_driver(
        session, tenant.tenant_id, d, body.model_dump(exclude_unset=True)
    )
    st = (await service.driver_stats(session, tenant.tenant_id, [d.id]))[d.id]
    return _driver_out(d, st, await _vehicles(session, tenant.tenant_id), utcnow().date())


@drivers_router.delete("/{driver_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_driver(
    driver_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    d = await service.get_driver(session, tenant.tenant_id, driver_id)
    await service.deactivate_driver(session, tenant.tenant_id, d)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------- vehicles


class VehicleIn(BaseModel):
    code: str = Field(default="", max_length=20, description="Fleet number; generated if empty")
    kind: str = Field(default="", max_length=60)
    make: str = Field(default="", max_length=60)
    model: str = Field(default="", max_length=60)
    year: int | None = Field(default=None, ge=1980, le=2100)
    plate: str = Field(default="", max_length=20)
    vin: str = Field(default="", max_length=17)
    capacity_pallets: int | None = Field(default=None, ge=0, le=100)
    status: VehicleStatus = VehicleStatus.IN_SERVICE
    odometer_mi: int = Field(default=0, ge=0)
    fuel_pct: int | None = Field(default=None, ge=0, le=100)
    next_service_on: date | None = None
    next_service_mi: int | None = Field(default=None, ge=0)
    home_base: str = Field(default="", max_length=120)
    notes: str = Field(default="", max_length=2000)


class VehiclePatch(BaseModel):
    kind: str | None = Field(default=None, max_length=60)
    make: str | None = Field(default=None, max_length=60)
    model: str | None = Field(default=None, max_length=60)
    year: int | None = Field(default=None, ge=1980, le=2100)
    plate: str | None = Field(default=None, max_length=20)
    vin: str | None = Field(default=None, max_length=17)
    capacity_pallets: int | None = Field(default=None, ge=0, le=100)
    status: VehicleStatus | None = None
    odometer_mi: int | None = Field(default=None, ge=0)
    fuel_pct: int | None = Field(default=None, ge=0, le=100)
    next_service_on: date | None = None
    next_service_mi: int | None = Field(default=None, ge=0)
    home_base: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=2000)


class VehicleOut(BaseModel):
    id: uuid.UUID
    code: str
    kind: str
    make: str
    model: str
    year: int | None
    plate: str
    vin: str
    capacity_pallets: int | None
    status: VehicleStatus
    odometer_mi: int
    fuel_pct: int | None
    next_service_on: date | None
    next_service_mi: int | None
    home_base: str
    notes: str
    driver: DriverRef | None
    current_shipment: ShipmentBrief | None
    deliveries_30d: int
    alerts: list[str]


class VehicleCounts(BaseModel):
    all: int = 0
    in_service: int = 0
    in_shop: int = 0
    out_of_service: int = 0
    on_the_road: int = 0
    needs_attention: int = 0


class VehiclePage(BaseModel):
    items: list[VehicleOut]
    counts: VehicleCounts


class VehicleDetail(VehicleOut):
    recent_shipments: list[ShipmentOut]


def _vehicle_out(
    v: Vehicle, st: service.Stats, drivers: dict[uuid.UUID, Driver], today: date
) -> VehicleOut:
    d = drivers.get(v.id)
    return VehicleOut(
        **{k: getattr(v, k) for k in VehicleIn.model_fields if k != "code"},
        id=v.id,
        code=v.code,
        driver=DriverRef(id=d.id, code=d.code, name=d.name) if d else None,
        current_shipment=_brief(st.current),
        deliveries_30d=st.deliveries_30d,
        alerts=service.vehicle_alerts(v, today),
    )


@vehicles_router.get("", response_model=VehiclePage)
async def list_vehicles(
    q: str | None = Query(default=None, max_length=100),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    vehicles = await service.list_vehicles(session, tenant.tenant_id, q)
    stats = await service.vehicle_stats(session, tenant.tenant_id, [v.id for v in vehicles])
    drivers = await service.drivers_by_vehicle(session, tenant.tenant_id)
    today = utcnow().date()
    items = [_vehicle_out(v, stats[v.id], drivers, today) for v in vehicles]
    counts = VehicleCounts(all=len(items))
    for i in items:
        setattr(counts, i.status, getattr(counts, i.status) + 1)
        counts.on_the_road += int(
            i.current_shipment is not None and i.current_shipment.status in service.MOVING
        )
        counts.needs_attention += int(bool(i.alerts))
    return VehiclePage(items=items, counts=counts)


@vehicles_router.post("", response_model=VehicleOut, status_code=status.HTTP_201_CREATED)
async def create_vehicle(
    body: VehicleIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    v = await service.create_vehicle(session, tenant.tenant_id, body.model_dump())
    return _vehicle_out(v, service.Stats(), {}, utcnow().date())


@vehicles_router.get("/{vehicle_id}", response_model=VehicleDetail)
async def get_vehicle(
    vehicle_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    v = await service.get_vehicle(session, tenant.tenant_id, vehicle_id)
    st = (await service.vehicle_stats(session, tenant.tenant_id, [v.id], recent=10))[v.id]
    drivers = await service.drivers_by_vehicle(session, tenant.tenant_id)
    out = _vehicle_out(v, st, drivers, utcnow().date())
    return VehicleDetail(
        **out.model_dump(),
        recent_shipments=await shipments.to_out(session, tenant.tenant_id, st.recent),
    )


@vehicles_router.patch("/{vehicle_id}", response_model=VehicleOut)
async def update_vehicle(
    vehicle_id: uuid.UUID,
    body: VehiclePatch,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    v = await service.get_vehicle(session, tenant.tenant_id, vehicle_id)
    v = await service.update_vehicle(
        session, tenant.tenant_id, v, body.model_dump(exclude_unset=True)
    )
    st = (await service.vehicle_stats(session, tenant.tenant_id, [v.id]))[v.id]
    drivers = await service.drivers_by_vehicle(session, tenant.tenant_id)
    return _vehicle_out(v, st, drivers, utcnow().date())


@vehicles_router.delete("/{vehicle_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_vehicle(
    vehicle_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    v = await service.get_vehicle(session, tenant.tenant_id, vehicle_id)
    await service.deactivate_vehicle(session, tenant.tenant_id, v)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------- assignment


class AssignmentIn(BaseModel):
    driver_id: uuid.UUID | None = None
    vehicle_id: uuid.UUID | None = Field(
        default=None, description="Defaults to the driver's usual vehicle"
    )
    use_driver_vehicle: bool = True


@assignment_router.put("/{shipment_id}/assignment", response_model=ShipmentOut)
async def assign_shipment(
    shipment_id: uuid.UUID,
    body: AssignmentIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Assign (or clear) the shipment's driver and vehicle."""
    s = await shipments.get_shipment(session, tenant.tenant_id, shipment_id)
    vehicle_id = body.vehicle_id
    if vehicle_id is None and body.driver_id and body.use_driver_vehicle:
        vehicle_id = (
            await service.get_driver(session, tenant.tenant_id, body.driver_id)
        ).vehicle_id
    s = await service.assign(session, tenant.tenant_id, s, body.driver_id, vehicle_id)
    return (await shipments.to_out(session, tenant.tenant_id, [s]))[0]
