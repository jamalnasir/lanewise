"""Public read interface of the CRM module for other modules (no cross-module joins)."""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.crm.models import Customer


async def customer_names(
    session: AsyncSession, tenant_id: uuid.UUID, ids: set[uuid.UUID]
) -> dict[uuid.UUID, str]:
    if not ids:
        return {}
    rows = await session.execute(
        select(Customer.id, Customer.name).where(
            Customer.tenant_id == tenant_id, Customer.id.in_(ids)
        )
    )
    return {row.id: row.name for row in rows}


async def customer_exists(session: AsyncSession, tenant_id: uuid.UUID, cid: uuid.UUID) -> bool:
    found = await session.scalar(
        select(Customer.id).where(Customer.tenant_id == tenant_id, Customer.id == cid)
    )
    return found is not None
