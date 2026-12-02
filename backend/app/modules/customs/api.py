import uuid

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.files import PDF, file_route
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.customs import service
from app.modules.customs.schemas import CustomsIn, ShipmentCustomsOut
from app.modules.identity.models import OPERATOR_ROLES
from app.modules.shipments import labels
from app.modules.shipments.service import get_shipment

router = APIRouter(prefix="/v1/shipments", tags=["customs"])
operators_only = require_role(OPERATOR_ROLES)


@router.get("/{shipment_id}/customs", response_model=ShipmentCustomsOut)
async def get_customs(
    shipment_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> ShipmentCustomsOut:
    """Whether this route needs a customs declaration, and the one on file."""
    shipment = await get_shipment(session, tenant.tenant_id, shipment_id)
    return await service.shipment_customs(session, tenant.tenant_id, shipment)


@router.put("/{shipment_id}/customs", response_model=ShipmentCustomsOut)
async def save_customs(
    shipment_id: uuid.UUID,
    body: CustomsIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> ShipmentCustomsOut:
    """Create or replace the declaration (contents, terms and invoice lines). Locked while
    the shipment has an active label: void it first to change what was filed."""
    shipment = await get_shipment(session, tenant.tenant_id, shipment_id)
    return await service.save_declaration(session, tenant.tenant_id, shipment, body)


@router.get("/{shipment_id}/customs/invoice", **file_route(PDF))
async def download_invoice(
    shipment_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    """Commercial invoice PDF: the carrier's copy once a label exists, otherwise a draft
    printed from the declaration."""
    shipment = await get_shipment(session, tenant.tenant_id, shipment_id)
    data, filename = await labels.invoice_file(session, tenant.tenant_id, shipment)
    return Response(
        data,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'inline; filename="{filename}"',
            "Cache-Control": "private, no-store",
        },
    )
