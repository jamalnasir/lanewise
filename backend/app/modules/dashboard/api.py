from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.tenancy import TenantContext, get_tenant, get_tenant_session
from app.modules.shipments import service as shipments
from app.modules.shipments.schemas import ShipmentCounts, ShipmentOut
from app.modules.shipments.service import ShipmentView

router = APIRouter(prefix="/v1/dashboard", tags=["dashboard"])


class DashboardSummary(BaseModel):
    counts: ShipmentCounts
    needs_attention: list[ShipmentOut]


@router.get("/summary", response_model=DashboardSummary)
async def summary(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> DashboardSummary:
    rows, _, counts = await shipments.list_shipments(
        session, tenant.tenant_id, ShipmentView.AT_RISK, None, None, 5, 0
    )
    return DashboardSummary(
        counts=counts, needs_attention=await shipments.to_out(session, tenant.tenant_id, rows)
    )
