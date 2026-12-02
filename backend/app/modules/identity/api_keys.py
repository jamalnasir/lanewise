"""API keys: other systems call the API as `Authorization: Bearer lw_...`.

Owners and admins create them in Settings › Integrations. A key acts with one of two roles:
read only ("viewer") or read and write ("operations_manager"); never admin. Only a SHA-256 of
the secret is stored and the secret is shown once. Revoking takes effect on the next request.
"""

import hashlib
import secrets
import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_control_session, utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.core.tenancy import API_KEY_PREFIX, TenantContext, get_tenant_session, require_role
from app.modules.identity.models import ADMIN_ROLES, ApiKey, Role, User

router = APIRouter(prefix="/v1/api-keys", tags=["api keys"])
admin_only = require_role(ADMIN_ROLES)
MAX_KEYS = 20

Access = Literal["read", "write"]
ROLE_FOR: dict[str, str] = {"read": Role.VIEWER, "write": Role.OPERATIONS_MANAGER}


def hash_secret(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


class ApiKeyIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    access: Access = "read"


class ApiKeyOut(BaseModel):
    id: uuid.UUID
    name: str
    prefix: str
    access: Access
    created_by: str
    created_at: datetime
    last_used_at: datetime | None


class ApiKeyCreated(ApiKeyOut):
    secret: str = Field(description="Shown once: store it now")


def _out(k: ApiKey, creator: str) -> ApiKeyOut:
    return ApiKeyOut(
        id=k.id,
        name=k.name,
        prefix=k.prefix,
        access="write" if k.role == Role.OPERATIONS_MANAGER else "read",
        created_by=creator,
        created_at=k.created_at,
        last_used_at=k.last_used_at,
    )


@router.get("", response_model=list[ApiKeyOut])
async def list_keys(
    tenant: TenantContext = Depends(admin_only),
    control: AsyncSession = Depends(get_control_session),
):
    rows = await control.execute(
        select(ApiKey, User.name)
        .join(User, User.id == ApiKey.created_by)
        .where(ApiKey.tenant_id == tenant.tenant_id, ApiKey.revoked_at.is_(None))
        .order_by(ApiKey.created_at.desc())
    )
    return [_out(k, name) for k, name in rows]


@router.post("", response_model=ApiKeyCreated, status_code=status.HTTP_201_CREATED)
async def create_key(
    body: ApiKeyIn,
    tenant: TenantContext = Depends(admin_only),
    control: AsyncSession = Depends(get_control_session),
    session: AsyncSession = Depends(get_tenant_session),
):
    live = await control.scalars(
        select(ApiKey.id).where(ApiKey.tenant_id == tenant.tenant_id, ApiKey.revoked_at.is_(None))
    )
    if len(list(live)) >= MAX_KEYS:
        raise DomainError(f"A workspace can have up to {MAX_KEYS} keys; revoke one first")
    secret = API_KEY_PREFIX + secrets.token_urlsafe(32)
    k = ApiKey(
        tenant_id=tenant.tenant_id,
        name=body.name.strip(),
        prefix=secret[:11],
        secret_hash=hash_secret(secret),
        role=ROLE_FOR[body.access],
        created_by=tenant.user_id,
    )
    control.add(k)
    await control.commit()
    user = await control.get(User, tenant.user_id)
    record_event(
        session,
        tenant.tenant_id,
        "api_key.created",
        str(k.id),
        {"name": k.name, "access": body.access},
    )
    await session.commit()
    return ApiKeyCreated(**_out(k, user.name if user else "").model_dump(), secret=secret)


@router.delete("/{key_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_key(
    key_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    control: AsyncSession = Depends(get_control_session),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    k = await control.scalar(
        select(ApiKey).where(
            ApiKey.id == key_id, ApiKey.tenant_id == tenant.tenant_id, ApiKey.revoked_at.is_(None)
        )
    )
    if k is None:
        raise NotFound("API key not found")
    k.revoked_at = utcnow()
    await control.commit()
    record_event(session, tenant.tenant_id, "api_key.revoked", str(k.id), {"name": k.name})
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
