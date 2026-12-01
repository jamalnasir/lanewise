import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.workspace.models import CompanyProfile


async def get_profile(session: AsyncSession, tenant_id: uuid.UUID) -> CompanyProfile:
    row = await session.scalar(select(CompanyProfile).where(CompanyProfile.tenant_id == tenant_id))
    if row is None:
        row = CompanyProfile(
            tenant_id=tenant_id,
            operating_days=["mon", "tue", "wed", "thu", "fri", "sat"],
            service_area=[],
        )
        session.add(row)
        await session.flush()
    return row


async def customer_identity(
    session: AsyncSession, tenant_id: uuid.UUID, company: str
) -> tuple[str, str]:
    """(sender name, reply-to address) for emails to customers."""
    p = await get_profile(session, tenant_id)
    return (p.sender_name or company, p.reply_to)
