import uuid

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import NotFound
from app.core.outbox import record_event
from app.modules.crm.models import Contact, Customer
from app.modules.crm.schemas import CustomerIn


async def list_customers(
    session: AsyncSession, tenant_id: uuid.UUID, limit: int, offset: int
) -> tuple[list[Customer], int]:
    base = select(Customer).where(Customer.tenant_id == tenant_id)
    total = await session.scalar(select(func.count()).select_from(base.subquery()))
    rows = await session.scalars(base.order_by(Customer.name).limit(limit).offset(offset))
    return list(rows), int(total or 0)


async def get_customer(session: AsyncSession, tenant_id: uuid.UUID, customer_id: uuid.UUID):
    customer = await session.scalar(
        select(Customer).where(Customer.tenant_id == tenant_id, Customer.id == customer_id)
    )
    if customer is None:
        raise NotFound(f"customer {customer_id} not found")
    return customer


async def create_customer(session: AsyncSession, tenant_id: uuid.UUID, data: CustomerIn):
    customer = Customer(tenant_id=tenant_id, **data.model_dump(exclude={"contacts"}))
    customer.contacts = [Contact(tenant_id=tenant_id, **c.model_dump()) for c in data.contacts]
    session.add(customer)
    await session.flush()
    record_event(session, tenant_id, "customer.created", str(customer.id), {"name": customer.name})
    await session.commit()
    return customer
