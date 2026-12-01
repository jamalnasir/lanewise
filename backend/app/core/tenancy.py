"""Tenant resolution.

Phase 0: the tenant comes from the `X-Tenant-ID` header so the web app and tests can run
without an identity provider. Phase 1 replaces this with the tenant claim from a verified
JWT (apps) or a hashed API-key lookup (partners); the dependency signature stays the same.
On Postgres the tenant is also set as `app.tenant_id`, which the RLS policies read.
"""

import uuid
from dataclasses import dataclass

from fastapi import Depends, Header, HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session


@dataclass(frozen=True)
class TenantContext:
    tenant_id: uuid.UUID


async def get_tenant(x_tenant_id: str = Header(..., alias="X-Tenant-ID")) -> TenantContext:
    try:
        return TenantContext(tenant_id=uuid.UUID(x_tenant_id))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="X-Tenant-ID must be a UUID") from exc


async def get_tenant_session(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_session),
) -> AsyncSession:
    if session.bind.dialect.name == "postgresql":
        await session.execute(
            text("SELECT set_config('app.tenant_id', :tid, false)"),
            {"tid": str(tenant.tenant_id)},
        )
    return session
