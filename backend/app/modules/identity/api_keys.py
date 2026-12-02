"""API keys: other systems call the API as `Authorization: Bearer lw_...`.

Owners and admins create them in Settings › Developers. A key acts with one of two roles:
read only ("viewer") or read and write ("operations_manager"); never admin. Only a SHA-256 of
the secret is stored and the secret is shown once. Revoking takes effect on the next request.

Keys are live (`lw_live_...`) or test (`lw_test_...`). A test key works on the same workspace
data but can only rate and buy labels through carrier sandbox accounts and the test carriers,
pays no Lanewise fee, and doesn't push tracking to store orders or email return labels.
Keys made before modes existed start with `lw_` and are live.
"""

import hashlib
import secrets
import uuid
from datetime import date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import versioning
from app.core.db import get_control_session, utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.core.tenancy import (
    API_KEY_PREFIX,
    TenantContext,
    get_tenant_session,
    key_limit,
    require_role,
)
from app.modules.identity import api_usage
from app.modules.identity.models import ADMIN_ROLES, ApiKey, ApiKeyUsage, ApiRequest, Role, User

router = APIRouter(prefix="/v1/api-keys", tags=["api keys"])
admin_only = require_role(ADMIN_ROLES)
MAX_KEYS = 20

Access = Literal["read", "write"]
Mode = Literal["live", "test"]
ROLE_FOR: dict[str, str] = {"read": Role.VIEWER, "write": Role.OPERATIONS_MANAGER}


def hash_secret(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


class ApiKeyIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    access: Access = "read"
    mode: Mode = "live"


class ApiKeyDayOut(BaseModel):
    day: date
    requests: int
    errors: int


class ApiKeyUsageOut(BaseModel):
    today: int
    last_7_days: int
    errors_7_days: int
    limited_7_days: int = Field(description="Requests refused for going over the rate limit")
    days: list[ApiKeyDayOut] = Field(description="The last 14 days, oldest first (UTC)")


class ApiKeyOut(BaseModel):
    id: uuid.UUID
    name: str
    prefix: str
    access: Access
    mode: Mode
    rate_limit: int = Field(description="Requests per minute")
    created_by: str
    created_at: datetime
    last_used_at: datetime | None
    usage: ApiKeyUsageOut
    api_version: str = Field(description="Used when a request sends no Lanewise-Version header")
    latest_version: str
    deprecated_calls: int = Field(description="Calls to deprecated endpoints in the last 30 days")


class ApiKeyPatch(BaseModel):
    api_version: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")


class ApiKeyCreated(ApiKeyOut):
    secret: str = Field(description="Shown once: store it now")


def _usage(rows: list[ApiKeyUsage]) -> ApiKeyUsageOut:
    by_day = {r.day: r for r in rows}
    end = api_usage.today()
    days = [end - timedelta(days=i) for i in range(api_usage.USAGE_DAYS - 1, -1, -1)]
    out = [
        ApiKeyDayOut(
            day=d,
            requests=by_day[d].requests if d in by_day else 0,
            errors=by_day[d].errors if d in by_day else 0,
        )
        for d in days
    ]
    week = [by_day[d] for d in days[-7:] if d in by_day]
    return ApiKeyUsageOut(
        today=out[-1].requests,
        last_7_days=sum(r.requests for r in week),
        errors_7_days=sum(r.errors for r in week),
        limited_7_days=sum(r.limited for r in week),
        days=out,
    )


def _out(
    k: ApiKey, creator: str, usage: list[ApiKeyUsage] | None = None, deprecated: int = 0
) -> ApiKeyOut:
    mode = k.mode or "live"
    return ApiKeyOut(
        id=k.id,
        name=k.name,
        prefix=k.prefix,
        access="write" if k.role == Role.OPERATIONS_MANAGER else "read",
        mode="test" if mode == "test" else "live",
        rate_limit=key_limit(mode),
        created_by=creator,
        created_at=k.created_at,
        last_used_at=k.last_used_at,
        usage=_usage(usage or []),
        api_version=k.api_version or versioning.latest(),
        latest_version=versioning.latest(),
        deprecated_calls=deprecated,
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
    rows = list(rows)
    ids = [k.id for k, _ in rows]
    usage = await api_usage.usage_by_key(control, ids)
    deprecated = (
        dict(
            (
                await control.execute(
                    select(ApiRequest.key_id, func.count())
                    .where(ApiRequest.key_id.in_(ids), ApiRequest.deprecated.is_(True))
                    .group_by(ApiRequest.key_id)
                )
            ).all()
        )
        if ids
        else {}
    )
    return [_out(k, name, usage.get(k.id), deprecated.get(k.id, 0)) for k, name in rows]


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
    secret = f"{API_KEY_PREFIX}{body.mode}_{secrets.token_urlsafe(32)}"
    k = ApiKey(
        tenant_id=tenant.tenant_id,
        name=body.name.strip(),
        prefix=secret[:16],
        secret_hash=hash_secret(secret),
        role=ROLE_FOR[body.access],
        mode=body.mode,
        api_version=versioning.latest(),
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
        {"name": k.name, "access": body.access, "mode": body.mode},
    )
    await session.commit()
    return ApiKeyCreated(**_out(k, user.name if user else "").model_dump(), secret=secret)


class ApiRequestOut(BaseModel):
    id: uuid.UUID
    key_id: uuid.UUID
    key_name: str
    key_mode: Mode
    key_revoked: bool
    created_at: datetime
    api_version: str
    deprecated: bool = Field(description="The endpoint called is deprecated")
    request_id: str = Field(description="Sent back as the Lanewise-Request-Id header")
    method: str
    path: str
    query: str
    status: int
    duration_ms: int
    ip: str
    user_agent: str
    error: str = Field(description="The error message, for 4xx and 5xx answers")


class ApiRequestPage(BaseModel):
    items: list[ApiRequestOut]
    next_before: datetime | None = Field(
        description="Pass as `before` for the next (older) page; null when there are no more"
    )
    retention_days: int


@router.get("/requests", response_model=ApiRequestPage)
async def request_log(
    key_id: uuid.UUID | None = None,
    outcome: Literal["all", "errors"] = "all",
    request_id: str | None = Query(default=None, max_length=64),
    before: datetime | None = None,
    limit: int = Query(default=50, ge=1, le=100),
    tenant: TenantContext = Depends(admin_only),
    control: AsyncSession = Depends(get_control_session),
) -> ApiRequestPage:
    """Recent requests made with this company's API keys, newest first (kept 30 days)."""
    q = (
        select(ApiRequest, ApiKey)
        .join(ApiKey, ApiKey.id == ApiRequest.key_id)
        .where(ApiRequest.tenant_id == tenant.tenant_id, ApiKey.tenant_id == tenant.tenant_id)
    )
    if key_id is not None:
        q = q.where(ApiRequest.key_id == key_id)
    if outcome == "errors":
        q = q.where(ApiRequest.status >= 400)
    if request_id:
        q = q.where(ApiRequest.request_id == request_id.strip().lower().replace("-", ""))
    if before is not None:
        q = q.where(ApiRequest.created_at < before)
    rows = list(
        await control.execute(
            q.order_by(ApiRequest.created_at.desc(), ApiRequest.id.desc()).limit(limit + 1)
        )
    )
    more = len(rows) > limit
    rows = rows[:limit]
    items = [
        ApiRequestOut(
            id=r.id,
            key_id=r.key_id,
            key_name=k.name,
            key_mode="test" if k.mode == "test" else "live",
            key_revoked=k.revoked_at is not None,
            created_at=r.created_at,
            request_id=r.request_id,
            method=r.method,
            path=r.path,
            query=r.query,
            status=r.status,
            duration_ms=r.duration_ms,
            ip=r.ip,
            user_agent=r.user_agent,
            error=r.error,
            api_version=r.api_version,
            deprecated=r.deprecated,
        )
        for r, k in rows
    ]
    return ApiRequestPage(
        items=items,
        next_before=items[-1].created_at if more and items else None,
        retention_days=api_usage.REQUEST_LOG_DAYS,
    )


@router.patch("/{key_id}", response_model=ApiKeyOut)
async def update_key(
    key_id: uuid.UUID,
    body: ApiKeyPatch,
    tenant: TenantContext = Depends(admin_only),
    control: AsyncSession = Depends(get_control_session),
    session: AsyncSession = Depends(get_tenant_session),
) -> ApiKeyOut:
    """Moves a key to another API version (usually the latest, after testing against it)."""
    if not versioning.known(body.api_version):
        valid = ", ".join(v.date for v in versioning.VERSIONS)
        raise DomainError(f"Unknown API version {body.api_version}. Use one of: {valid}")
    k = await control.scalar(
        select(ApiKey).where(
            ApiKey.id == key_id, ApiKey.tenant_id == tenant.tenant_id, ApiKey.revoked_at.is_(None)
        )
    )
    if k is None:
        raise NotFound("API key not found")
    before = k.api_version
    k.api_version = body.api_version
    await control.commit()
    record_event(
        session,
        tenant.tenant_id,
        "api_key.version_changed",
        str(k.id),
        {"name": k.name, "from": before, "to": body.api_version},
    )
    await session.commit()
    creator = await control.get(User, k.created_by)
    usage = await api_usage.usage_by_key(control, [k.id])
    return _out(k, creator.name if creator else "", usage.get(k.id))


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
