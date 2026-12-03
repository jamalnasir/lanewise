import logging
import uuid
from datetime import datetime, time, timedelta
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, Header, Query, Response, status
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import idempotency
from app.core.db import get_control_session, utcnow
from app.core.files import PDF, file_route
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.identity.models import OPERATOR_ROLES, Organization
from app.modules.orders import service as orders
from app.modules.returns import service as returns
from app.modules.shipments import labels, service
from app.modules.shipments.models import RiskLevel
from app.modules.shipments.schemas import (
    BuyLabelIn,
    RatesOut,
    ShipmentCreate,
    ShipmentOut,
    ShipmentPage,
    TransitionIn,
)
from app.modules.shipments.service import ShipmentView
from app.modules.warehouse import shipping as warehouse_shipping

operators_only = require_role(OPERATOR_ROLES)
log = logging.getLogger(__name__)
router = APIRouter(prefix="/v1/shipments", tags=["shipments"])


def _day_window(day: str | None, tz: str) -> tuple[datetime, datetime] | None:
    """today / tomorrow / week (next 7 days) / past7 in the viewer's zone, as UTC bounds."""
    if not day:
        return None
    try:
        zone = ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        zone = ZoneInfo("UTC")
    start = datetime.combine(utcnow().astimezone(zone).date(), time(0), tzinfo=zone)
    spans = {
        "today": (start, start + timedelta(days=1)),
        "tomorrow": (start + timedelta(days=1), start + timedelta(days=2)),
        "week": (start, start + timedelta(days=7)),
        "past7": (start - timedelta(days=7), start + timedelta(days=1)),
    }
    return spans.get(day)


@router.get("", response_model=ShipmentPage)
async def list_shipments(
    view: ShipmentView = ShipmentView.ALL,
    customer_id: uuid.UUID | None = None,
    q: str | None = Query(default=None, max_length=100),
    driver_id: uuid.UUID | None = None,
    unassigned: bool = Query(default=False, description="Only loads with no driver"),
    risk: RiskLevel | None = None,
    lane: str | None = Query(default=None, max_length=200, description="Origin|Destination"),
    day: Literal["today", "tomorrow", "week", "past7"] | None = Query(
        default=None, description="Delivery window overlaps this day/range (viewer's zone)"
    ),
    tz: str = Query(default="UTC", max_length=60),
    sort: Literal["priority", "number", "status", "eta", "risk", "pickup"] = "priority",
    order: Literal["asc", "desc"] = "asc",
    limit: int = Query(default=25, ge=1, le=200),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> ShipmentPage:
    pair = tuple(lane.split("|", 1)) if lane and "|" in lane else None
    rows, total, counts = await service.list_shipments(
        session,
        tenant.tenant_id,
        view,
        customer_id,
        q,
        limit,
        offset,
        driver_id=driver_id,
        unassigned=unassigned,
        risk=risk,
        lane=pair,  # type: ignore[arg-type]
        window=_day_window(day, tz),
        sort=sort,
        descending=order == "desc",
    )
    items = await service.to_out(session, tenant.tenant_id, rows)
    return ShipmentPage(items=items, total=total, counts=counts)


class LaneOut(BaseModel):
    origin: str
    destination: str
    shipments: int


@router.get("/lanes", response_model=list[LaneOut])
async def shipment_lanes(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """The busiest origin → destination lanes, for the lane filter."""
    return [LaneOut(**x) for x in await service.lanes(session, tenant.tenant_id)]


@router.get("/{shipment_id}", response_model=ShipmentOut)
async def get_shipment(
    shipment_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> ShipmentOut:
    shipment = await service.get_shipment(session, tenant.tenant_id, shipment_id)
    return (await service.to_out(session, tenant.tenant_id, [shipment]))[0]


@router.post("", response_model=ShipmentOut, status_code=status.HTTP_201_CREATED)
async def create_shipment(
    body: ShipmentCreate,
    response: Response,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key", max_length=255),
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    if idempotency_key:
        previous = await idempotency.find_response(session, tenant.tenant_id, idempotency_key)
        if previous is not None:
            return JSONResponse(
                previous.response,
                status_code=previous.status_code,
                headers={"Idempotent-Replayed": "true"},
            )
    shipment = await service.create_shipment(session, tenant.tenant_id, body)
    out = (await service.to_out(session, tenant.tenant_id, [shipment]))[0]
    if idempotency_key:
        idempotency.store_response(
            session, tenant.tenant_id, idempotency_key, 201, jsonable_encoder(out)
        )
        await session.commit()
    response.headers["Location"] = f"/v1/shipments/{shipment.id}"
    return out


@router.post("/{shipment_id}/transitions", response_model=ShipmentOut)
async def transition_shipment(
    shipment_id: uuid.UUID,
    body: TransitionIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> ShipmentOut:
    shipment = await service.get_shipment(session, tenant.tenant_id, shipment_id)
    shipment = await service.transition(
        session, tenant.tenant_id, shipment, body.status, body.description, body.location
    )
    return (await service.to_out(session, tenant.tenant_id, [shipment]))[0]


# ---------------------------------------------------------------- rates, labels, tracking


@router.post("/{shipment_id}/rates", response_model=RatesOut)
async def shipment_rates(
    shipment_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> RatesOut:
    """Live prices from every connected carrier account (and the test carriers locally)."""
    shipment = await service.get_shipment(session, tenant.tenant_id, shipment_id)
    return await labels.get_rates(session, tenant.tenant_id, shipment, test_mode=tenant.test_mode)


@router.post("/{shipment_id}/label", response_model=ShipmentOut)
async def buy_label(
    shipment_id: uuid.UUID,
    body: BuyLabelIn,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key", max_length=255),
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Buy a label. Send an Idempotency-Key: a retried request never buys a second label."""
    key = f"label:{shipment_id}:{idempotency_key}" if idempotency_key else None
    if key:
        previous = await idempotency.find_response(session, tenant.tenant_id, key)
        if previous is not None:
            return JSONResponse(
                previous.response,
                status_code=previous.status_code,
                headers={"Idempotent-Replayed": "true"},
            )
    shipment = await service.get_shipment(session, tenant.tenant_id, shipment_id)
    shipment = await labels.buy_label(
        session, control, tenant.tenant_id, shipment, body, test_mode=tenant.test_mode
    )
    try:  # a store order gets the tracking number; failures stay on the order
        # Test keys never reach a store or a buyer's inbox.
        if not tenant.test_mode:
            await orders.label_bought(session, tenant.tenant_id, shipment)
            org = await control.get(Organization, tenant.tenant_id)
            # A return shipment: its label is emailed to the buyer.
            await returns.label_bought(
                session, tenant.tenant_id, shipment, company=org.name if org else "The store"
            )
    except Exception:
        log.exception("order update after label failed for %s", shipment.number)
        await session.rollback()
        shipment = await service.get_shipment(session, tenant.tenant_id, shipment_id)
    if not tenant.test_mode:
        try:  # a store order's units leave the shelves (if no pick list took them already)
            await warehouse_shipping.label_bought(session, tenant.tenant_id, shipment)
        except Exception:
            log.exception("stock update after label failed for %s", shipment.number)
            await session.rollback()
            shipment = await service.get_shipment(session, tenant.tenant_id, shipment_id)
    out = (await service.to_out(session, tenant.tenant_id, [shipment]))[0]
    if key:
        idempotency.store_response(session, tenant.tenant_id, key, 200, jsonable_encoder(out))
        await session.commit()
    return out


@router.get("/{shipment_id}/label", **file_route(PDF, "text/plain"))
async def download_label(
    shipment_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    shipment = await service.get_shipment(session, tenant.tenant_id, shipment_id)
    data, content_type, filename = await labels.label_file(shipment)
    return Response(
        data,
        media_type=content_type,
        headers={
            "Content-Disposition": f'inline; filename="{filename}"',
            "Cache-Control": "private, no-store",
        },
    )


@router.post("/{shipment_id}/label/void", response_model=ShipmentOut)
async def void_label(
    shipment_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> ShipmentOut:
    shipment = await service.get_shipment(session, tenant.tenant_id, shipment_id)
    shipment = await labels.void_label(session, tenant.tenant_id, shipment)
    try:
        await orders.label_voided(session, tenant.tenant_id, shipment)
        await returns.label_voided(session, tenant.tenant_id, shipment)
    except Exception:
        log.exception("order update after void failed for %s", shipment.number)
        await session.rollback()
        shipment = await service.get_shipment(session, tenant.tenant_id, shipment_id)
    try:  # what the label took off the shelves goes back
        await warehouse_shipping.label_voided(session, tenant.tenant_id, shipment)
    except Exception:
        log.exception("stock update after void failed for %s", shipment.number)
        await session.rollback()
        shipment = await service.get_shipment(session, tenant.tenant_id, shipment_id)
    return (await service.to_out(session, tenant.tenant_id, [shipment]))[0]


@router.post("/{shipment_id}/tracking/refresh", response_model=ShipmentOut)
async def refresh_tracking(
    shipment_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> ShipmentOut:
    shipment = await service.get_shipment(session, tenant.tenant_id, shipment_id)
    shipment = await labels.refresh_tracking(session, tenant.tenant_id, shipment)
    return (await service.to_out(session, tenant.tenant_id, [shipment]))[0]
