import uuid

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.crm import service
from app.modules.crm.models import Customer
from app.modules.crm.schemas import CustomerIn, CustomerOut, CustomerPage, CustomerStats
from app.modules.identity.models import OPERATOR_ROLES
from app.modules.shipments.queries import stats_by_customer

operators_only = require_role(OPERATOR_ROLES)
router = APIRouter(prefix="/v1/customers", tags=["crm"])


async def _stats(
    session: AsyncSession, tenant_id: uuid.UUID, ids: list[uuid.UUID]
) -> dict[uuid.UUID, CustomerStats]:
    raw = await stats_by_customer(session, tenant_id, ids)
    return {
        cid: CustomerStats(
            active_shipments=s.active,
            completed_shipments=s.completed,
            on_time_rate=s.on_time_rate,
        )
        for cid, s in raw.items()
    }


def _out(customer: Customer, stats: dict[uuid.UUID, CustomerStats]) -> CustomerOut:
    out = CustomerOut.model_validate(customer)
    out.stats = stats.get(customer.id, CustomerStats())
    return out


@router.get("", response_model=CustomerPage)
async def list_customers(
    limit: int = Query(default=25, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> CustomerPage:
    rows, total = await service.list_customers(session, tenant.tenant_id, limit, offset)
    stats = await _stats(session, tenant.tenant_id, [c.id for c in rows])
    return CustomerPage(items=[_out(c, stats) for c in rows], total=total)


@router.get("/{customer_id}", response_model=CustomerOut)
async def get_customer(
    customer_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> CustomerOut:
    customer = await service.get_customer(session, tenant.tenant_id, customer_id)
    return _out(customer, await _stats(session, tenant.tenant_id, [customer.id]))


@router.post("", response_model=CustomerOut, status_code=status.HTTP_201_CREATED)
async def create_customer(
    body: CustomerIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> CustomerOut:
    customer = await service.create_customer(session, tenant.tenant_id, body)
    return _out(customer, {})
