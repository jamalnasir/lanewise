"""Vehicle service records, fuel log, the fleet service schedule and the vehicle report."""

import re
import uuid
from datetime import date, datetime, timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends, Response, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.fleet import maintenance as m
from app.modules.fleet import service
from app.modules.fleet.maintenance import ServiceKind, ServiceStatus
from app.modules.identity.models import OPERATOR_ROLES

operators_only = require_role(OPERATOR_ROLES)
router = APIRouter(tags=["fleet"])


class ServiceOut(BaseModel):
    id: uuid.UUID
    vehicle_id: uuid.UUID
    kind: ServiceKind
    title: str
    status: ServiceStatus
    scheduled_for: datetime
    completed_on: date | None
    odometer_mi: int | None
    cost: float | None
    shop: str
    extra_items: list[str]
    notes: str
    marked_in_shop: bool


class ScheduledOut(ServiceOut):
    notified_driver: str | None = Field(description="Email the booking went to, if any")


class ServiceIn(BaseModel):
    kind: ServiceKind = ServiceKind.PM_A
    title: str = Field(default="", max_length=120, description="Defaults to the kind's name")
    scheduled_for: datetime
    shop: str = Field(default="", max_length=120)
    extra_items: list[str] = Field(default_factory=list, max_length=12)
    notes: str = Field(default="", max_length=2000)
    notify_driver: bool = False
    mark_in_shop: bool = False


class ServicePatch(BaseModel):
    kind: ServiceKind | None = None
    title: str | None = Field(default=None, max_length=120)
    scheduled_for: datetime | None = None
    shop: str | None = Field(default=None, max_length=120)
    extra_items: list[str] | None = Field(default=None, max_length=12)
    notes: str | None = Field(default=None, max_length=2000)


class ServiceCompleteIn(BaseModel):
    completed_on: date | None = Field(default=None, description="Defaults to today")
    odometer_mi: int | None = Field(default=None, ge=0)
    cost: Decimal | None = Field(default=None, ge=0, le=1_000_000, decimal_places=2)
    notes: str | None = Field(default=None, max_length=2000)


class FuelOut(BaseModel):
    id: uuid.UUID
    vehicle_id: uuid.UUID
    filled_on: date
    gallons: float
    cost: float | None
    odometer_mi: int | None
    location: str


class FuelIn(BaseModel):
    filled_on: date
    gallons: Decimal = Field(gt=0, le=1000, decimal_places=2)
    cost: Decimal | None = Field(default=None, ge=0, le=100_000, decimal_places=2)
    odometer_mi: int | None = Field(default=None, ge=0)
    location: str = Field(default="", max_length=120)


class ScheduleVehicle(BaseModel):
    id: uuid.UUID
    code: str
    kind: str
    status: str
    odometer_mi: int
    next_service_on: date | None
    next_service_mi: int | None
    inspection_due_on: date | None


class ScheduleItem(ServiceOut):
    vehicle: ScheduleVehicle


class DueVehicle(ScheduleVehicle):
    reasons: list[str]
    booked: bool = Field(description="A service visit is already scheduled")


class ServiceSchedule(BaseModel):
    scheduled: list[ScheduleItem]
    due: list[DueVehicle]


def service_out(r: m.ServiceRecord) -> ServiceOut:
    return ServiceOut.model_validate(r, from_attributes=True)


def fuel_out(f: m.FuelLog) -> FuelOut:
    return FuelOut.model_validate(f, from_attributes=True)


def _clean_items(items: list[str]) -> list[str]:
    return [i.strip()[:80] for i in items if i.strip()]


async def _vehicle(session: AsyncSession, tenant: TenantContext, vehicle_id: uuid.UUID):
    return await service.get_vehicle(session, tenant.tenant_id, vehicle_id)


# ---------------------------------------------------------------- service records


@router.get("/v1/vehicles/{vehicle_id}/service", response_model=list[ServiceOut])
async def list_service(
    vehicle_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    v = await _vehicle(session, tenant, vehicle_id)
    return [service_out(r) for r in await m.list_service(session, tenant.tenant_id, v.id)]


@router.post(
    "/v1/vehicles/{vehicle_id}/service",
    response_model=ScheduledOut,
    status_code=status.HTTP_201_CREATED,
)
async def schedule_service(
    vehicle_id: uuid.UUID,
    body: ServiceIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Book a service visit. Optionally email the vehicle's regular driver and put the vehicle
    in the shop now (it goes back in service when the visit is completed or cancelled)."""
    v = await _vehicle(session, tenant, vehicle_id)
    data = body.model_dump(exclude={"notify_driver", "mark_in_shop"})
    data["extra_items"] = _clean_items(body.extra_items)
    r, notified = await m.schedule_service(
        session,
        tenant.tenant_id,
        v,
        data,
        notify_driver=body.notify_driver,
        mark_in_shop=body.mark_in_shop,
    )
    return ScheduledOut(**service_out(r).model_dump(), notified_driver=notified)


@router.patch("/v1/vehicles/{vehicle_id}/service/{record_id}", response_model=ServiceOut)
async def update_service(
    vehicle_id: uuid.UUID,
    record_id: uuid.UUID,
    body: ServicePatch,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    r = await m.get_service(session, tenant.tenant_id, vehicle_id, record_id)
    data = body.model_dump(exclude_unset=True)
    for k in ("kind", "title", "scheduled_for", "shop", "notes"):
        if k in data and data[k] is None:
            del data[k]  # these can't be cleared
    if data.get("extra_items") is not None:
        data["extra_items"] = _clean_items(data["extra_items"])
    elif "extra_items" in data:
        data["extra_items"] = []
    return service_out(await m.update_service(session, tenant.tenant_id, r, data))


@router.post("/v1/vehicles/{vehicle_id}/service/{record_id}/complete", response_model=ServiceOut)
async def complete_service(
    vehicle_id: uuid.UUID,
    record_id: uuid.UUID,
    body: ServiceCompleteIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    v = await _vehicle(session, tenant, vehicle_id)
    r = await m.get_service(session, tenant.tenant_id, v.id, record_id)
    r = await m.complete_service(
        session,
        tenant.tenant_id,
        v,
        r,
        completed_on=body.completed_on or utcnow().date(),
        odometer_mi=body.odometer_mi,
        cost=body.cost,
        notes=body.notes,
    )
    return service_out(r)


@router.post("/v1/vehicles/{vehicle_id}/service/{record_id}/cancel", response_model=ServiceOut)
async def cancel_service(
    vehicle_id: uuid.UUID,
    record_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    v = await _vehicle(session, tenant, vehicle_id)
    r = await m.get_service(session, tenant.tenant_id, v.id, record_id)
    return service_out(await m.cancel_service(session, tenant.tenant_id, v, r))


@router.delete(
    "/v1/vehicles/{vehicle_id}/service/{record_id}", status_code=status.HTTP_204_NO_CONTENT
)
async def delete_service(
    vehicle_id: uuid.UUID,
    record_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    v = await _vehicle(session, tenant, vehicle_id)
    r = await m.get_service(session, tenant.tenant_id, v.id, record_id)
    await m.delete_service(session, tenant.tenant_id, v, r)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------- fuel log


@router.get("/v1/vehicles/{vehicle_id}/fuel", response_model=list[FuelOut])
async def list_fuel(
    vehicle_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    v = await _vehicle(session, tenant, vehicle_id)
    return [fuel_out(f) for f in await m.list_fuel(session, tenant.tenant_id, v.id)]


@router.post(
    "/v1/vehicles/{vehicle_id}/fuel", response_model=FuelOut, status_code=status.HTTP_201_CREATED
)
async def add_fuel(
    vehicle_id: uuid.UUID,
    body: FuelIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Log a fill. A higher odometer reading also moves the vehicle's odometer up."""
    v = await _vehicle(session, tenant, vehicle_id)
    return fuel_out(await m.add_fuel(session, tenant.tenant_id, v, body.model_dump()))


@router.delete("/v1/vehicles/{vehicle_id}/fuel/{fuel_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_fuel(
    vehicle_id: uuid.UUID,
    fuel_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    v = await _vehicle(session, tenant, vehicle_id)
    await m.delete_fuel(session, tenant.tenant_id, v, fuel_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------- report and schedule


@router.get(
    "/v1/vehicles/{vehicle_id}/report.csv",
    response_class=Response,
    responses={200: {"content": {"text/csv": {}}}},
)
async def vehicle_report(
    vehicle_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    """The vehicle's details, service history and fuel log as one CSV."""
    v = await _vehicle(session, tenant, vehicle_id)
    driver = (await service.drivers_by_vehicle(session, tenant.tenant_id)).get(v.id)
    body = await m.report_csv(session, tenant.tenant_id, v, driver)
    name = re.sub(r"[^A-Za-z0-9-]+", "-", v.code).strip("-") or "vehicle"
    return Response(
        content=body,
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{name}-report.csv"'},
    )


def _schedule_vehicle(v) -> ScheduleVehicle:
    return ScheduleVehicle.model_validate(v, from_attributes=True)


@router.get("/v1/vehicle-service", response_model=ServiceSchedule)
async def service_schedule(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Every booked service visit across the fleet, and the vehicles due by date, mileage or
    DOT inspection."""
    vehicles = {v.id: v for v in await service.list_vehicles(session, tenant.tenant_id)}
    booked = [
        r for r in await m.scheduled_service(session, tenant.tenant_id) if r.vehicle_id in vehicles
    ]
    today = utcnow().date()
    due = []
    for v in vehicles.values():
        reasons = []
        if v.next_service_on is not None:
            days = (v.next_service_on - today).days
            if days < 0:
                reasons.append(f"Service overdue since {v.next_service_on.isoformat()}")
            elif days <= service.SERVICE_WARNING_DAYS:
                reasons.append(f"Service due {v.next_service_on.isoformat()}")
        if v.next_service_mi is not None:
            left = v.next_service_mi - v.odometer_mi
            if left <= 0:
                reasons.append(f"Service mileage passed by {-left:,} mi")
            elif left <= service.SERVICE_WARNING_MI:
                reasons.append(f"Service due in {left:,} mi")
        if v.inspection_due_on is not None and v.inspection_due_on <= today + timedelta(
            days=service.EXPIRY_WARNING_DAYS
        ):
            reasons.append(f"DOT inspection due {v.inspection_due_on.isoformat()}")
        if reasons:
            due.append(
                DueVehicle(
                    **_schedule_vehicle(v).model_dump(),
                    reasons=reasons,
                    booked=any(r.vehicle_id == v.id for r in booked),
                )
            )
    return ServiceSchedule(
        scheduled=[
            ScheduleItem(
                **service_out(r).model_dump(), vehicle=_schedule_vehicle(vehicles[r.vehicle_id])
            )
            for r in booked
        ],
        due=due,
    )
