import uuid
from datetime import date, time, timedelta

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.files import CSV, file_route
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.ai.models import AgentSuggestion, SuggestionStatus
from app.modules.fleet import service as fleet
from app.modules.identity.models import OPERATOR_ROLES
from app.modules.routeplans import service
from app.modules.routeplans.models import PlanStatus, RoutePlan

operators_only = require_role(OPERATOR_ROLES)
router = APIRouter(prefix="/v1/route-plans", tags=["routes"])


class StopIn(BaseModel):
    id: uuid.UUID | None = Field(default=None, description="An existing stop to keep")
    name: str = Field(min_length=1, max_length=160)
    customer_id: uuid.UUID | None = None
    shipment_id: uuid.UUID | None = None
    address: str = Field(default="", max_length=200)
    city: str = Field(default="", max_length=120)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    window_start: time
    window_end: time
    service_minutes: int = Field(default=15, ge=0, le=480)
    notes: str = Field(default="", max_length=500)


class DepotIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


class PlanIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    plan_date: date
    depart_time: time
    depot: DepotIn
    driver_id: uuid.UUID | None = None
    vehicle_id: uuid.UUID | None = None
    stops: list[StopIn] = Field(default=[], max_length=50)


class PlanPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    plan_date: date | None = None
    depart_time: time | None = None
    driver_id: uuid.UUID | None = None
    vehicle_id: uuid.UUID | None = None
    status: PlanStatus | None = None


class StopsIn(BaseModel):
    stops: list[StopIn] = Field(max_length=50)


class MetricsOut(BaseModel):
    distance_mi: float
    drive_minutes: float
    fuel_cost: float
    co2_kg: float
    in_window: int
    stops: int
    finish: str


class StopOut(BaseModel):
    id: uuid.UUID
    position: int
    name: str
    customer_id: uuid.UUID | None
    shipment_id: uuid.UUID | None
    address: str
    city: str
    lat: float
    lng: float
    window_start: str
    window_end: str
    service_minutes: int
    notes: str
    eta: str
    late_minutes: float
    moved: int = Field(description="Places earlier (+) or later (-) in the proposed order")


class PersonRef(BaseModel):
    id: uuid.UUID
    label: str
    detail: str


class PlanSummary(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    plan_date: date
    depart_time: str
    status: PlanStatus
    stops: int
    driver: PersonRef | None
    vehicle: PersonRef | None
    has_proposal: bool


class PlanOut(PlanSummary):
    depot_name: str
    depot_lat: float
    depot_lng: float
    current: list[StopOut]
    current_metrics: MetricsOut
    proposed: list[StopOut] | None
    proposed_metrics: MetricsOut | None
    reason: str
    road_times: bool = Field(description="False: travel times are straight-line estimates")


def _hhmm(t: time) -> str:
    return f"{t.hour:02d}:{t.minute:02d}"


async def _refs(session: AsyncSession, tenant_id: uuid.UUID, plan: RoutePlan):
    driver = vehicle = None
    if plan.driver_id:
        d = await fleet.get_driver(session, tenant_id, plan.driver_id)
        driver = PersonRef(id=d.id, label=d.name, detail=d.code)
    if plan.vehicle_id:
        v = await fleet.get_vehicle(session, tenant_id, plan.vehicle_id)
        detail = " · ".join(
            p for p in (v.kind, f"{v.capacity_pallets} pallets" if v.capacity_pallets else "") if p
        )
        vehicle = PersonRef(id=v.id, label=v.code, detail=detail)
    return driver, vehicle


async def _summary(session, tenant_id, p: RoutePlan) -> PlanSummary:
    driver, vehicle = await _refs(session, tenant_id, p)
    return PlanSummary(
        id=p.id,
        code=p.code,
        name=p.name,
        plan_date=p.plan_date,
        depart_time=_hhmm(p.depart_time),
        status=p.status,
        stops=len(p.stops),
        driver=driver,
        vehicle=vehicle,
        has_proposal=bool(p.suggested_order),
    )


def _stops(timings: list[service.StopTiming], moves: dict[uuid.UUID, int]) -> list[StopOut]:
    return [
        StopOut(
            id=t.stop.id,
            position=t.position,
            name=t.stop.name,
            customer_id=t.stop.customer_id,
            shipment_id=t.stop.shipment_id,
            address=t.stop.address,
            city=t.stop.city,
            lat=t.stop.lat,
            lng=t.stop.lng,
            window_start=_hhmm(t.stop.window_start),
            window_end=_hhmm(t.stop.window_end),
            service_minutes=t.stop.service_minutes,
            notes=t.stop.notes,
            eta=t.eta,
            late_minutes=t.late_minutes,
            moved=moves.get(t.stop.id, 0),
        )
        for t in timings
    ]


async def _agent_order(
    session: AsyncSession, tenant_id: uuid.UUID, p: RoutePlan
) -> list[str] | None:
    """The Route agent's open re-order for this plan, if the plan still has the stop order the
    agent looked at (otherwise the proposal would no longer fit)."""
    rows = await session.scalars(
        select(AgentSuggestion).where(
            AgentSuggestion.tenant_id == tenant_id,
            AgentSuggestion.kind == "resequence_route",
            AgentSuggestion.status == SuggestionStatus.OPEN,
        )
    )
    current = [str(s.id) for s in p.stops]
    for s in rows:
        action = s.action or {}
        if action.get("plan_id") == str(p.id) and action.get("from_order") == current:
            order = action.get("order")
            return [str(x) for x in order] if isinstance(order, list) else None
    return None


async def _out(session: AsyncSession, tenant_id: uuid.UUID, p: RoutePlan) -> PlanOut:
    preview = None if p.suggested_order else await _agent_order(session, tenant_id, p)
    v = await service.view(p, preview)
    summary = await _summary(session, tenant_id, p)
    return PlanOut(
        **summary.model_dump(),
        depot_name=p.depot_name,
        depot_lat=p.depot_lat,
        depot_lng=p.depot_lng,
        current=_stops(v.current, {}),
        current_metrics=MetricsOut(**v.current_metrics.__dict__),
        proposed=_stops(v.suggested, v.moves) if v.suggested else None,
        proposed_metrics=MetricsOut(**v.suggested_metrics.__dict__)
        if v.suggested_metrics
        else None,
        reason=v.reason,
        road_times=v.roads,
    )


async def _check_refs(session, tenant_id, driver_id, vehicle_id):
    if driver_id:
        await fleet.get_driver(session, tenant_id, driver_id)
    if vehicle_id:
        await fleet.get_vehicle(session, tenant_id, vehicle_id)


@router.get("", response_model=list[PlanSummary])
async def list_plans(
    start: date = Query(alias="from"),
    end: date | None = Query(default=None, alias="to"),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    end = end or start
    if (end - start) > timedelta(days=62):
        end = start + timedelta(days=62)
    plans = await service.list_plans(session, tenant.tenant_id, start, end)
    return [await _summary(session, tenant.tenant_id, p) for p in plans]


@router.post("", response_model=PlanOut, status_code=status.HTTP_201_CREATED)
async def create_plan(
    body: PlanIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    await _check_refs(session, tenant.tenant_id, body.driver_id, body.vehicle_id)
    data = body.model_dump(exclude={"depot", "stops"})
    data |= {
        "depot_name": body.depot.name,
        "depot_lat": body.depot.lat,
        "depot_lng": body.depot.lng,
    }
    data["stops"] = [s.model_dump(exclude={"id"}) for s in body.stops]
    p = await service.create_plan(session, tenant.tenant_id, data)
    return await _out(session, tenant.tenant_id, p)


@router.get("/{plan_id}", response_model=PlanOut)
async def get_plan(
    plan_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    return await _out(
        session, tenant.tenant_id, await service.get_plan(session, tenant.tenant_id, plan_id)
    )


@router.patch("/{plan_id}", response_model=PlanOut)
async def update_plan(
    plan_id: uuid.UUID,
    body: PlanPatch,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    data = body.model_dump(exclude_unset=True)
    await _check_refs(session, tenant.tenant_id, data.get("driver_id"), data.get("vehicle_id"))
    p = await service.get_plan(session, tenant.tenant_id, plan_id)
    p = await service.update_plan(session, tenant.tenant_id, p, data)
    return await _out(session, tenant.tenant_id, p)


@router.put("/{plan_id}/stops", response_model=PlanOut)
async def replace_stops(
    plan_id: uuid.UUID,
    body: StopsIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Edit stops: send the full list in its new order; stops with an id are kept."""
    p = await service.get_plan(session, tenant.tenant_id, plan_id)
    p = await service.replace_stops(
        session, tenant.tenant_id, p, [s.model_dump() for s in body.stops]
    )
    return await _out(session, tenant.tenant_id, p)


@router.post("/{plan_id}/optimize", response_model=PlanOut)
async def optimize(
    plan_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Find a better stop order (road travel times, delivery windows). It's a proposal until
    applied."""
    p = await service.get_plan(session, tenant.tenant_id, plan_id)
    p = await service.optimize(session, tenant.tenant_id, p)
    return await _out(session, tenant.tenant_id, p)


@router.post("/{plan_id}/apply", response_model=PlanOut)
async def apply(
    plan_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    p = await service.get_plan(session, tenant.tenant_id, plan_id)
    p = await service.apply_suggestion(session, tenant.tenant_id, p)
    return await _out(session, tenant.tenant_id, p)


@router.post("/{plan_id}/dismiss", response_model=PlanOut)
async def dismiss(
    plan_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    p = await service.get_plan(session, tenant.tenant_id, plan_id)
    p = await service.dismiss_suggestion(session, tenant.tenant_id, p)
    return await _out(session, tenant.tenant_id, p)


@router.get("/{plan_id}/manifest", **file_route(CSV))
async def manifest(
    plan_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    p = await service.get_plan(session, tenant.tenant_id, plan_id)
    driver, vehicle = await _refs(session, tenant.tenant_id, p)
    v = await service.view(p)
    body = service.manifest_csv(
        v, driver.label if driver else "", f"{vehicle.label} · {vehicle.detail}" if vehicle else ""
    )
    filename = f"{p.code}-{p.plan_date.isoformat()}-manifest.csv"
    return Response(
        body,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "private, no-store",
        },
    )


@router.delete("/{plan_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_plan(
    plan_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    p = await service.get_plan(session, tenant.tenant_id, plan_id)
    await service.delete_plan(session, tenant.tenant_id, p)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
