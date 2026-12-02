import base64
import binascii
import csv
import io
import uuid
from datetime import date, datetime
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import current_actor, record_event
from app.core.storage import get_storage
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.fleet import maintenance, service
from app.modules.fleet.maintenance_api import FuelOut, ServiceOut, fuel_out, service_out
from app.modules.fleet.models import Driver, DutyStatus, Vehicle, VehicleStatus
from app.modules.identity.models import OPERATOR_ROLES
from app.modules.shipments import service as shipments
from app.modules.shipments.models import RiskLevel, Shipment, ShipmentStatus
from app.modules.shipments.schemas import ShipmentOut

operators_only = require_role(OPERATOR_ROLES)
drivers_router = APIRouter(prefix="/v1/drivers", tags=["fleet"])
vehicles_router = APIRouter(prefix="/v1/vehicles", tags=["fleet"])
assignment_router = APIRouter(prefix="/v1/shipments", tags=["fleet"])

DriverStatus = Literal["driving", "onboarding", "assigned", "available", "on_break", "off_duty"]
Endorsement = Literal["hazmat", "tanker", "doubles_triples", "passenger", "school_bus"]
PreferredContact = Literal["sms", "phone", "email"]
DriverType = Literal["company", "owner_operator", "lease_operator"]
HosRule = Literal["us_70_8", "us_60_7", "ca_80_8"]
Team = Literal["solo", "team"]
CheckStatus = Literal["pending", "done", "attention"]
FuelType = Literal["diesel", "renewable_diesel", "cng", "electric", "gasoline"]
Ownership = Literal["owned", "leased", "rented"]


class DriverProfileFields(BaseModel):
    date_of_birth: date | None = None
    preferred_contact: PreferredContact = "sms"
    languages: str = Field(default="", max_length=120)
    cdl_number: str = Field(default="", max_length=30)
    cdl_state: str = Field(default="", max_length=2)
    endorsements: list[Endorsement] = Field(default_factory=list, max_length=5)
    restrictions: str = Field(default="", max_length=120)
    years_driving: int | None = Field(default=None, ge=0, le=70)
    driver_type: DriverType = "company"
    pay_rate: str = Field(default="", max_length=60)
    hos_rule: HosRule = "us_70_8"
    fuel_card: str = Field(default="", max_length=40)
    team: Team = "solo"


PROFILE_FIELDS = list(DriverProfileFields.model_fields)


class CheckOut(BaseModel):
    key: str
    label: str
    status: CheckStatus
    note: str
    at: str | None
    by: str


class CheckIn(BaseModel):
    status: CheckStatus
    note: str = Field(default="", max_length=300)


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
    has_photo: bool = False
    photo_version: str = ""


def driver_ref(d: Driver) -> DriverRef:
    return DriverRef(
        id=d.id,
        code=d.code,
        name=d.name,
        has_photo=bool(d.photo_key),
        photo_version=photo_version(d),
    )


# ---------------------------------------------------------------- drivers


class DriverIn(DriverProfileFields):
    skip_onboarding: bool = Field(
        default=False, description="Already onboarded: put the driver straight on the roster"
    )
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
    date_of_birth: date | None = None
    preferred_contact: PreferredContact | None = None
    languages: str | None = Field(default=None, max_length=120)
    cdl_number: str | None = Field(default=None, max_length=30)
    cdl_state: str | None = Field(default=None, max_length=2)
    endorsements: list[Endorsement] | None = Field(default=None, max_length=5)
    restrictions: str | None = Field(default=None, max_length=120)
    years_driving: int | None = Field(default=None, ge=0, le=70)
    driver_type: DriverType | None = None
    pay_rate: str | None = Field(default=None, max_length=60)
    hos_rule: HosRule | None = None
    fuel_card: str | None = Field(default=None, max_length=40)
    team: Team | None = None


class DriverOut(DriverProfileFields):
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
    onboarding: bool
    checks: list[CheckOut]
    # Customers' delivery ratings (1-5) on this driver's loads, last 90 days.
    rating: float | None = None
    ratings: int = 0
    has_photo: bool = False
    photo_version: str = ""


class DriverCounts(BaseModel):
    all: int = 0
    driving: int = 0
    onboarding: int = 0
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
        onboarding=d.onboarding,
        checks=[CheckOut(**c) for c in service.check_list(d)],
        has_photo=bool(d.photo_key),
        photo_version=photo_version(d),
        **{k: getattr(d, k) for k in PROFILE_FIELDS if k != "endorsements"},
        endorsements=d.endorsements or [],
    )


async def _add_ratings(session: AsyncSession, tenant_id: uuid.UUID, items: list[DriverOut]) -> None:
    from app.modules.feedback.api import scores_by  # feedback reads shipments; import late

    scores = await scores_by(session, tenant_id, "driver_id", [i.id for i in items])
    for i in items:
        if i.id in scores:
            i.rating, i.ratings = scores[i.id].avg_rating, scores[i.id].responses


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
    await _add_ratings(session, tenant.tenant_id, items)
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


@drivers_router.get("/export.csv", response_class=Response)
async def export_drivers(
    q: str | None = Query(default=None, max_length=100),
    status_filter: DriverStatus | None = Query(default=None, alias="status"),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    """The roster as CSV (same filters as the list)."""
    page = await list_drivers(q, status_filter, tenant, session)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(
        [
            "Code", "Name", "Status", "Phone", "Email", "Home base", "Driver type",
            "Licence class", "CDL number", "CDL state", "Licence expires", "Endorsements",
            "Medical card expires", "Hired", "Vehicle", "Current shipment",
            "Deliveries 30d", "On-time 30d", "Alerts",
        ]
    )  # fmt: skip
    for d in page.items:
        w.writerow(
            [
                d.code, d.name, d.status, d.phone, d.email, d.home_base, d.driver_type,
                d.license_class, d.cdl_number, d.cdl_state, d.license_expires_on or "",
                " ".join(d.endorsements), d.medical_expires_on or "", d.hired_on or "",
                d.vehicle.code if d.vehicle else "",
                d.current_shipment.number if d.current_shipment else "",
                d.deliveries_30d,
                f"{d.on_time_30d:.3f}" if d.on_time_30d is not None else "",
                "; ".join(d.alerts),
            ]
        )  # fmt: skip
    record_event(session, tenant.tenant_id, "driver.exported", "", {"rows": len(page.items)})
    await session.commit()
    return Response(
        buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="drivers.csv"'},
    )


@drivers_router.put("/{driver_id}/checks/{key}", response_model=DriverOut)
async def set_driver_check(
    driver_id: uuid.UUID,
    key: str,
    body: CheckIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Mark an onboarding check done, pending or needing attention. The driver joins the
    roster once every check they need is done."""
    d = await service.get_driver(session, tenant.tenant_id, driver_id)
    d = await service.set_check(
        session, tenant.tenant_id, d, key, body.status, body.note.strip(), current_actor().name
    )
    st = (await service.driver_stats(session, tenant.tenant_id, [d.id]))[d.id]
    return _driver_out(d, st, await _vehicles(session, tenant.tenant_id), utcnow().date())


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
    await _add_ratings(session, tenant.tenant_id, [out])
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
    engine: str = Field(default="", max_length=80)
    fuel_type: FuelType = "diesel"
    plate_state: str = Field(default="", max_length=2)
    registration_expires_on: date | None = None
    gvwr_lb: int | None = Field(default=None, ge=0, le=200_000)
    axles: int | None = Field(default=None, ge=1, le=12)
    ownership: Ownership = "owned"
    in_service_on: date | None = None
    trailer: str = Field(default="", max_length=40)
    eld_device: str = Field(default="", max_length=60)
    pm_interval_mi: int | None = Field(default=None, ge=500, le=100_000)
    inspection_due_on: date | None = Field(default=None, description="Annual DOT inspection")
    insurance_policy: str = Field(default="", max_length=60)
    insurance_expires_on: date | None = None
    toll_tag: str = Field(default="", max_length=40)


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
    engine: str | None = Field(default=None, max_length=80)
    fuel_type: FuelType | None = None
    plate_state: str | None = Field(default=None, max_length=2)
    registration_expires_on: date | None = None
    gvwr_lb: int | None = Field(default=None, ge=0, le=200_000)
    axles: int | None = Field(default=None, ge=1, le=12)
    ownership: Ownership | None = None
    in_service_on: date | None = None
    trailer: str | None = Field(default=None, max_length=40)
    eld_device: str | None = Field(default=None, max_length=60)
    pm_interval_mi: int | None = Field(default=None, ge=500, le=100_000)
    inspection_due_on: date | None = None
    insurance_policy: str | None = Field(default=None, max_length=60)
    insurance_expires_on: date | None = None
    toll_tag: str | None = Field(default=None, max_length=40)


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
    engine: str
    fuel_type: FuelType
    plate_state: str
    registration_expires_on: date | None
    gvwr_lb: int | None
    axles: int | None
    ownership: Ownership
    in_service_on: date | None
    trailer: str
    eld_device: str
    pm_interval_mi: int | None
    inspection_due_on: date | None
    insurance_policy: str
    insurance_expires_on: date | None
    toll_tag: str
    driver: DriverRef | None
    current_shipment: ShipmentBrief | None
    deliveries_30d: int
    alerts: list[str]
    # From the fuel log, service records and shipments (null: not enough data).
    mpg_30d: float | None
    utilization_30d: float | None
    next_scheduled_service: datetime | None
    service_due_7d: bool
    low_fuel: bool
    # The uploaded photo; the version changes with each upload so browsers fetch the new one.
    has_photo: bool = False
    photo_version: str = ""


class VehicleCounts(BaseModel):
    all: int = 0
    in_service: int = 0
    in_shop: int = 0
    out_of_service: int = 0
    on_the_road: int = 0
    needs_attention: int = 0
    service_due_7d: int = 0
    low_fuel: int = 0
    kinds: dict[str, int] = Field(default_factory=dict, description="Vehicles per type")


class VehicleKpis(BaseModel):
    mpg_30d: float | None = Field(description="Fleet miles / gallons from the fuel log")
    utilization_30d: float | None = Field(description="Average share of days with a load")
    in_shop: int
    avg_shop_days: float | None = Field(
        default=None, description="Booked visit to completion, last 90 days' completed visits"
    )


class VehiclePage(BaseModel):
    items: list[VehicleOut]
    counts: VehicleCounts
    kpis: VehicleKpis


class VehicleDetail(VehicleOut):
    recent_shipments: list[ShipmentOut]
    service_records: list[ServiceOut]
    fuel_logs: list[FuelOut]
    cost_per_mile_30d: float | None
    fuel_fills_30d: int
    lifetime_service_cost: float


def _vehicle_out(
    v: Vehicle,
    st: service.Stats,
    drivers: dict[uuid.UUID, Driver],
    today: date,
    mx: maintenance.Metrics | None = None,
) -> VehicleOut:
    d = drivers.get(v.id)
    return VehicleOut(
        **{k: getattr(v, k) for k in VehicleIn.model_fields if k != "code"},
        id=v.id,
        code=v.code,
        driver=driver_ref(d) if d else None,
        current_shipment=_brief(st.current),
        deliveries_30d=st.deliveries_30d,
        alerts=service.vehicle_alerts(v, today),
        mpg_30d=mx.mpg_30d if mx else None,
        utilization_30d=mx.utilization_30d if mx else None,
        next_scheduled_service=mx.next_scheduled if mx else None,
        service_due_7d=maintenance.service_due(v, mx or maintenance.Metrics(), today),
        low_fuel=maintenance.low_fuel(v),
        has_photo=bool(v.photo_key),
        photo_version=photo_version(v),
    )


def photo_version(v: Vehicle | Driver) -> str:
    return v.photo_key.rsplit("/", 1)[-1][:12] if v.photo_key else ""


PHOTO_TYPES = {"image/jpeg", "image/png", "image/webp"}
PHOTO_MAX = 8 * 1024 * 1024


class VehiclePhotoIn(BaseModel):
    content_type: str = Field(description="JPEG, PNG or WebP")
    data_base64: str = Field(description="The photo, base64-encoded (max 8 MB)")


class VehiclePhotoOut(BaseModel):
    has_photo: bool
    photo_version: str


def _attention(i: VehicleOut) -> tuple[int, str]:
    """Alerts first, then vehicles in the shop, then the rest; by code within each."""
    if i.status != VehicleStatus.IN_SHOP and i.alerts:
        return (0, i.code)
    return (1 if i.status == VehicleStatus.IN_SHOP else 2, i.code)


@vehicles_router.get("", response_model=VehiclePage)
async def list_vehicles(
    q: str | None = Query(default=None, max_length=100),
    status_filter: VehicleStatus | None = Query(default=None, alias="status"),
    service_due: bool = Query(default=False, description="Service due within 7 days"),
    low_fuel: bool = Query(default=False, description="Fuel under 25%"),
    kind: str | None = Query(default=None, max_length=60),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Vehicles sorted by attention (alerts, then in the shop, then by code). Counts and KPIs
    cover the whole fleet (or the search), before the status/service/fuel/type filters."""
    vehicles = await service.list_vehicles(session, tenant.tenant_id, q)
    ids = [v.id for v in vehicles]
    stats = await service.vehicle_stats(session, tenant.tenant_id, ids)
    drivers = await service.drivers_by_vehicle(session, tenant.tenant_id)
    today = utcnow().date()
    mx = await maintenance.metrics(session, tenant.tenant_id, ids, today)
    items = [_vehicle_out(v, stats[v.id], drivers, today, mx[v.id]) for v in vehicles]
    counts = VehicleCounts(all=len(items))
    for i in items:
        setattr(counts, i.status, getattr(counts, i.status) + 1)
        counts.on_the_road += int(
            i.current_shipment is not None and i.current_shipment.status in service.MOVING
        )
        counts.needs_attention += int(bool(i.alerts))
        counts.service_due_7d += int(i.service_due_7d)
        counts.low_fuel += int(i.low_fuel)
        if i.kind:
            counts.kinds[i.kind] = counts.kinds.get(i.kind, 0) + 1
    miles = sum(m.miles_30d for m in mx.values() if m.mpg_30d is not None)
    gallons = sum(m.gallons_30d for m in mx.values() if m.mpg_30d is not None)
    used = [m.utilization_30d for m in mx.values() if m.utilization_30d is not None]
    kpis = VehicleKpis(
        mpg_30d=round(miles / float(gallons), 1) if gallons else None,
        utilization_30d=round(sum(used) / len(used), 3) if used else None,
        in_shop=counts.in_shop,
        avg_shop_days=await maintenance.average_shop_days(session, tenant.tenant_id, today),
    )
    items = [
        i
        for i in sorted(items, key=_attention)
        if (status_filter is None or i.status == status_filter)
        and (not service_due or i.service_due_7d)
        and (not low_fuel or i.low_fuel)
        and (not kind or i.kind == kind)
    ]
    return VehiclePage(items=items, counts=counts, kpis=kpis)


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
    today = utcnow().date()
    mx = (await maintenance.metrics(session, tenant.tenant_id, [v.id], today))[v.id]
    out = _vehicle_out(v, st, drivers, today, mx)
    records = await maintenance.list_service(session, tenant.tenant_id, v.id, limit=20)
    fills = await maintenance.list_fuel(session, tenant.tenant_id, v.id, limit=20)
    lifetime = await maintenance.lifetime_service_cost(session, tenant.tenant_id, v.id)
    return VehicleDetail(
        **out.model_dump(),
        recent_shipments=await shipments.to_out(session, tenant.tenant_id, st.recent),
        service_records=[service_out(r) for r in records],
        fuel_logs=[fuel_out(f) for f in fills],
        cost_per_mile_30d=mx.cost_per_mile_30d,
        fuel_fills_30d=mx.fills_30d,
        lifetime_service_cost=float(lifetime),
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


@vehicles_router.put("/{vehicle_id}/photo", response_model=VehiclePhotoOut)
async def upload_vehicle_photo(
    vehicle_id: uuid.UUID,
    body: VehiclePhotoIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    v = await service.get_vehicle(session, tenant.tenant_id, vehicle_id)
    kind = body.content_type.lower()
    if kind not in PHOTO_TYPES:
        raise DomainError("Upload a JPEG, PNG or WebP photo")
    try:
        data = base64.b64decode(body.data_base64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise DomainError("The photo couldn't be read") from exc
    if not data:
        raise DomainError("The photo is empty")
    if len(data) > PHOTO_MAX:
        raise DomainError("The photo must be 8 MB or smaller")
    key = f"{tenant.tenant_id}/vehicles/{v.id}/{uuid.uuid4().hex}"
    await get_storage().put(key, data, kind)
    v.photo_key, v.photo_type = key, kind
    record_event(session, tenant.tenant_id, "vehicle.photo_changed", str(v.id), {"code": v.code})
    await session.commit()
    return VehiclePhotoOut(has_photo=True, photo_version=photo_version(v))


@vehicles_router.delete("/{vehicle_id}/photo", response_model=VehiclePhotoOut)
async def delete_vehicle_photo(
    vehicle_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    v = await service.get_vehicle(session, tenant.tenant_id, vehicle_id)
    v.photo_key, v.photo_type = "", ""
    record_event(session, tenant.tenant_id, "vehicle.photo_removed", str(v.id), {"code": v.code})
    await session.commit()
    return VehiclePhotoOut(has_photo=False, photo_version="")


@vehicles_router.get("/{vehicle_id}/photo")
async def get_vehicle_photo(
    vehicle_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    v = await service.get_vehicle(session, tenant.tenant_id, vehicle_id)
    if not v.photo_key:
        raise NotFound("No photo for this vehicle")
    data = await get_storage().get(v.photo_key)
    return Response(
        data,
        media_type=v.photo_type,
        headers={"Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff"},
    )


@vehicles_router.delete("/{vehicle_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_vehicle(
    vehicle_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    v = await service.get_vehicle(session, tenant.tenant_id, vehicle_id)
    await service.deactivate_vehicle(session, tenant.tenant_id, v)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


class VehicleDriverIn(BaseModel):
    driver_id: uuid.UUID | None = Field(description="None: no regular driver")


class VehicleDriverOut(BaseModel):
    driver: DriverRef | None


@vehicles_router.put("/{vehicle_id}/driver", response_model=VehicleDriverOut)
async def reassign_vehicle_driver(
    vehicle_id: uuid.UUID,
    body: VehicleDriverIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Set which driver regularly uses this vehicle (any other driver who had it loses it)."""
    v = await service.get_vehicle(session, tenant.tenant_id, vehicle_id)
    d = await maintenance.reassign_driver(session, tenant.tenant_id, v, body.driver_id)
    return VehicleDriverOut(driver=driver_ref(d) if d else None)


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


async def _store_photo(tenant_id: uuid.UUID, folder: str, body: VehiclePhotoIn) -> tuple[str, str]:
    """Checks and stores an uploaded photo; returns its storage key and type."""
    kind = body.content_type.lower()
    if kind not in PHOTO_TYPES:
        raise DomainError("Upload a JPEG, PNG or WebP photo")
    try:
        data = base64.b64decode(body.data_base64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise DomainError("The photo couldn't be read") from exc
    if not data:
        raise DomainError("The photo is empty")
    if len(data) > PHOTO_MAX:
        raise DomainError("The photo must be 8 MB or smaller")
    key = f"{tenant_id}/{folder}/{uuid.uuid4().hex}"
    await get_storage().put(key, data, kind)
    return key, kind


async def _photo_response(obj: Vehicle | Driver, what: str) -> Response:
    if not obj.photo_key:
        raise NotFound(f"No photo for this {what}")
    data = await get_storage().get(obj.photo_key)
    return Response(
        data,
        media_type=obj.photo_type,
        headers={"Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff"},
    )


@drivers_router.put("/{driver_id}/photo", response_model=VehiclePhotoOut)
async def upload_driver_photo(
    driver_id: uuid.UUID,
    body: VehiclePhotoIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    d = await service.get_driver(session, tenant.tenant_id, driver_id)
    d.photo_key, d.photo_type = await _store_photo(tenant.tenant_id, f"drivers/{d.id}", body)
    record_event(session, tenant.tenant_id, "driver.photo_changed", str(d.id), {"name": d.name})
    await session.commit()
    return VehiclePhotoOut(has_photo=True, photo_version=photo_version(d))


@drivers_router.delete("/{driver_id}/photo", response_model=VehiclePhotoOut)
async def delete_driver_photo(
    driver_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    d = await service.get_driver(session, tenant.tenant_id, driver_id)
    d.photo_key, d.photo_type = "", ""
    record_event(session, tenant.tenant_id, "driver.photo_removed", str(d.id), {"name": d.name})
    await session.commit()
    return VehiclePhotoOut(has_photo=False, photo_version="")


@drivers_router.get("/{driver_id}/photo")
async def get_driver_photo(
    driver_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    d = await service.get_driver(session, tenant.tenant_id, driver_id)
    return await _photo_response(d, "driver")
