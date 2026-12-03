import uuid
from dataclasses import dataclass

from fastapi import Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import NotFound
from app.core.storage import get_storage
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


@dataclass(frozen=True)
class Brand:
    """How the company appears to its customers (portal, tracking page, emails)."""

    name: str  # the sender name, else the company name
    color: str  # "#rrggbb" or "" for the default
    logo_version: str  # "" when there's no logo; changes when the logo does
    phone: str
    email: str  # where customer replies go
    website: str


def logo_version(p: CompanyProfile) -> str:
    return p.logo_key.rsplit("/", 1)[-1][:12] if p.logo_key else ""


async def brand(session: AsyncSession, tenant_id: uuid.UUID, company: str) -> Brand:
    p = await get_profile(session, tenant_id)
    return Brand(
        name=p.sender_name or company,
        color=p.brand_color,
        logo_version=logo_version(p),
        phone=p.phone,
        email=p.reply_to,
        website=p.website,
    )


async def logo_response(session: AsyncSession, tenant_id: uuid.UUID) -> Response:
    """The company logo for customer-facing pages (public: it's on every email too)."""
    p = await get_profile(session, tenant_id)
    if not p.logo_key:
        raise NotFound("No logo")
    data = await get_storage().get(p.logo_key)
    return Response(
        data,
        media_type=p.logo_type,
        headers={"Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff"},
    )


async def customer_identity(
    session: AsyncSession, tenant_id: uuid.UUID, company: str
) -> tuple[str, str]:
    """(sender name, reply-to address) for emails to customers."""
    p = await get_profile(session, tenant_id)
    return (p.sender_name or company, p.reply_to)
