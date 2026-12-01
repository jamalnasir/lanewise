from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.tenancy import TenantContext, get_tenant, get_tenant_session
from app.modules.dashboard.home import DashboardHome, build_home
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


@router.get("/home", response_model=DashboardHome)
async def home(
    tz: str | None = Query(default=None, max_length=60, description="IANA zone of the viewer"),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> DashboardHome:
    """Everything the Overview page needs beyond /summary. "Today" is the viewer's day in `tz`
    (the company's time zone when it's missing or unknown)."""
    return await build_home(session, tenant.tenant_id, tz)
