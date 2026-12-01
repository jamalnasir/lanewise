import uuid

from fastapi import APIRouter, Depends, Header, Query, Response, status
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import idempotency
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.identity.models import OPERATOR_ROLES
from app.modules.shipments import service
from app.modules.shipments.schemas import ShipmentCreate, ShipmentOut, ShipmentPage, TransitionIn
from app.modules.shipments.service import ShipmentView

operators_only = require_role(OPERATOR_ROLES)
router = APIRouter(prefix="/v1/shipments", tags=["shipments"])


@router.get("", response_model=ShipmentPage)
async def list_shipments(
    view: ShipmentView = ShipmentView.ALL,
    customer_id: uuid.UUID | None = None,
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=25, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> ShipmentPage:
    rows, total, counts = await service.list_shipments(
        session, tenant.tenant_id, view, customer_id, q, limit, offset
    )
    items = await service.to_out(session, tenant.tenant_id, rows)
    return ShipmentPage(items=items, total=total, counts=counts)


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
