"""Who is calling, for which company, and which database serves them.

Every API call carries `Authorization: Bearer <access token>`. The token is a short-lived JWT
naming the user, company (tenant) and session. On top of verifying it, each request checks the
control database that the session is still live and the membership still exists, so signing
out a device or removing a member takes effect immediately rather than when the token expires.
The role comes from the membership row, so role changes also apply at once.

Business endpoints then get a session on that company's own database (get_tenant_session).
"""

import uuid
from collections.abc import AsyncIterator, Iterable
from dataclasses import dataclass

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import access
from app.core.db import get_control_session, open_tenant_session, utcnow
from app.core.errors import DomainError
from app.core.outbox import Actor, describe_client, set_actor
from app.core.security import InvalidToken, decode_access_token

_bearer = HTTPBearer(auto_error=False, description="Access token from /v1/auth/login")


@dataclass(frozen=True)
class TenantContext:
    tenant_id: uuid.UUID
    user_id: uuid.UUID
    role: str
    session_id: uuid.UUID
    # False when the workspace requires two-factor and this user hasn't set it up yet.
    two_factor_ok: bool = True
    # Set when the caller is an API key; test keys only reach sandbox carriers.
    api_key_id: uuid.UUID | None = None
    test_mode: bool = False


class TwoFactorRequired(DomainError):
    status_code = 403
    code = "two_factor_required"


def _unauthorized(detail: str = "Not signed in") -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


async def get_tenant(
    request: Request,
    creds: HTTPAuthorizationCredentials | None = Depends(_bearer),
    control: AsyncSession = Depends(get_control_session),
) -> TenantContext:
    # Imported here so core stays free of module imports at load time.
    from app.modules.identity.models import AuthSession, Membership, Organization, User

    if creds is None or creds.scheme.lower() != "bearer":
        raise _unauthorized()
    if creds.credentials.startswith(API_KEY_PREFIX):
        return await _api_key_tenant(request, creds.credentials, control)
    try:
        claims = decode_access_token(creds.credentials)
    except InvalidToken as exc:
        raise _unauthorized("Session expired or invalid") from exc

    row = (
        await control.execute(
            select(
                Membership.role, Organization.require_two_factor, User.totp_enabled_at, User.name
            )
            .join(AuthSession, AuthSession.user_id == Membership.user_id)
            .join(User, User.id == Membership.user_id)
            .join(Organization, Organization.id == Membership.tenant_id)
            .where(
                AuthSession.id == claims.session_id,
                AuthSession.user_id == claims.user_id,
                AuthSession.tenant_id == claims.tenant_id,
                AuthSession.revoked_at.is_(None),
                AuthSession.expires_at > utcnow(),
                Membership.tenant_id == claims.tenant_id,
                User.is_active.is_(True),
            )
        )
    ).first()
    if row is None:
        raise _unauthorized("Session ended")
    # Everything this request records in the audit log is attributed to this person.
    set_actor(
        Actor(
            "person",
            row.name,
            str(claims.user_id),
            describe_client(request.headers.get("user-agent", "")),
        )
    )
    # What the member's role may use. API keys aren't limited this way: a read key reads and a
    # write key changes what it always could (admin-only actions still need an admin).
    access.check(str(row.role), request.method, request.url.path)
    return TenantContext(
        tenant_id=claims.tenant_id,
        user_id=claims.user_id,
        role=str(row.role),
        session_id=claims.session_id,
        two_factor_ok=not row.require_two_factor or row.totp_enabled_at is not None,
    )


API_KEY_PREFIX = "lw_"


async def _api_key_tenant(request: Request, secret: str, control: AsyncSession) -> TenantContext:
    """An API key instead of a signed-in person: acts with the key's own role, in its company.
    Revoked keys, and keys whose creator has left the company, stop working at once."""
    from app.modules.identity.api_keys import hash_secret
    from app.modules.identity.models import ApiKey, Membership

    row = (
        await control.execute(
            select(ApiKey)
            .join(
                Membership,
                (Membership.user_id == ApiKey.created_by)
                & (Membership.tenant_id == ApiKey.tenant_id),
            )
            .where(ApiKey.secret_hash == hash_secret(secret), ApiKey.revoked_at.is_(None))
        )
    ).scalar_one_or_none()
    if row is None:
        raise _unauthorized("API key not recognised or revoked")
    await _apply_quota(request, row)
    # No Lanewise-Version header: the key's pinned version applies.
    if getattr(request.state, "api_version", None) is None:
        request.state.api_version = row.api_version
    now = utcnow()
    if row.last_used_at is None or (now - row.last_used_at).total_seconds() > 300:
        row.last_used_at = now
        await control.commit()
    set_actor(Actor("api_key", row.name, str(row.id), "API key"))
    return TenantContext(
        tenant_id=row.tenant_id,
        user_id=row.created_by,
        role=row.role,
        session_id=row.id,
        api_key_id=row.id,
        test_mode=row.mode == "test",
    )


def key_limit(mode: str) -> int:
    from app.core.config import get_settings

    s = get_settings()
    return s.api_test_rate_limit if mode == "test" else s.api_rate_limit


async def _apply_quota(request: Request, key) -> None:
    """Per-key requests per minute. The numbers go on request.state; the API-usage middleware
    turns them into X-RateLimit-* headers and counts the request against the key."""
    from app.core.ratelimit import api_quota

    limit = key_limit(key.mode)
    count, reset = await api_quota.hit(str(key.id))
    request.state.api_key_id = key.id
    request.state.api_tenant_id = key.tenant_id
    request.state.rate_limit = (limit, max(0, limit - count), reset)
    if count > limit:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Rate limit reached: {limit} requests a minute for this key. "
            f"Try again in {reset}s.",
            headers={"Retry-After": str(max(1, reset))},
        )


async def get_verified_tenant(tenant: TenantContext = Depends(get_tenant)) -> TenantContext:
    """Like get_tenant, but also enforces the workspace's two-factor policy. Used for business
    data and admin actions; account endpoints (status, setup, sign-out) use get_tenant so a
    person can still finish setting up two-factor."""
    if not tenant.two_factor_ok:
        raise TwoFactorRequired(
            "This workspace requires two-factor authentication. Set it up to continue."
        )
    return tenant


async def get_tenant_session(
    tenant: TenantContext = Depends(get_verified_tenant),
    control: AsyncSession = Depends(get_control_session),
) -> AsyncIterator[AsyncSession]:
    """A session on the calling company's own database."""
    from app.modules.identity.provisioning import tenant_db_for

    db_name = await tenant_db_for(control, tenant.tenant_id)
    async with open_tenant_session(db_name) as session:
        yield session


def require_role(roles: Iterable[str]):
    """Dependency factory: 403 unless the caller's role is in `roles`."""
    allowed = frozenset(str(r) for r in roles)

    async def _check(tenant: TenantContext = Depends(get_verified_tenant)) -> TenantContext:
        if tenant.role not in allowed:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Your role does not allow this action")
        return tenant

    return _check
