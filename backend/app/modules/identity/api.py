import uuid

from fastapi import APIRouter, Depends, Request, Response, status
from pydantic import BaseModel, EmailStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import access
from app.core.config import get_settings
from app.core.db import get_control_session, utcnow
from app.core.email import EmailSender, get_dev_mailbox, get_email_sender
from app.core.errors import NotFound
from app.core.ratelimit import client_ip, login_limiter, mfa_limiter, reset_limiter
from app.core.tenancy import TenantContext, get_tenant, require_role
from app.modules.identity import service
from app.modules.identity.demo import DEMO_ACCOUNTS, DEMO_TENANT_ID, demo_login_enabled
from app.modules.identity.models import ADMIN_ROLES, Membership, User
from app.modules.identity.schemas import (
    AcceptInviteIn,
    AuthEventOut,
    ForgotIn,
    InvitationIn,
    InvitationOut,
    InvitePreviewOut,
    LoginIn,
    LoginVerifyIn,
    MemberOut,
    MeOut,
    MfaChallengeOut,
    OrgDetailOut,
    OrgOut,
    OrgUpdate,
    RecoveryCodesOut,
    RefreshIn,
    ResetIn,
    RoleUpdate,
    SessionOut,
    SignupIn,
    SwitchIn,
    TokenOut,
    TwoFactorCodeIn,
    TwoFactorDisableIn,
    TwoFactorSetupOut,
    TwoFactorStatusOut,
    UserOut,
    WorkspaceOut,
)
from app.modules.identity.service import ClientInfo, _aware

auth_router = APIRouter(prefix="/v1/auth", tags=["auth"])
org_router = APIRouter(prefix="/v1/org", tags=["organization"])
dev_router = APIRouter(prefix="/v1/dev", tags=["dev"])

admin_only = require_role(ADMIN_ROLES)


def _client(request: Request) -> ClientInfo:
    return ClientInfo(ip=client_ip(request), user_agent=request.headers.get("user-agent", ""))


# ---------------------------------------------------------------- /v1/auth (public)


@auth_router.post("/signup", response_model=TokenOut, status_code=status.HTTP_201_CREATED)
async def signup(
    body: SignupIn, request: Request, session: AsyncSession = Depends(get_control_session)
):
    await login_limiter.hit(f"signup:{client_ip(request)}")
    return await service.signup(
        session, body.name, body.email, body.password, body.company_name, _client(request)
    )


@auth_router.post("/login", response_model=TokenOut | MfaChallengeOut)
async def login(
    body: LoginIn, request: Request, session: AsyncSession = Depends(get_control_session)
):
    """Returns session tokens, or `{mfa_required: true, mfa_token}` when the account has
    two-factor on; then call /login/verify with that token and a code."""
    await login_limiter.hit(f"login:{service.normalize_email(body.email)}:{client_ip(request)}")
    return await service.login(session, body.email, body.password, body.tenant_id, _client(request))


class DemoAccountOut(BaseModel):
    email: str
    name: str
    role: str


class DemoAccountsOut(BaseModel):
    company: str
    accounts: list[DemoAccountOut]


class DemoLoginIn(BaseModel):
    email: EmailStr


def _require_demo() -> None:
    if not demo_login_enabled():
        raise NotFound("Not found")


@auth_router.get("/demo-accounts", response_model=DemoAccountsOut, include_in_schema=False)
async def demo_accounts(session: AsyncSession = Depends(get_control_session)):
    """Local demo only (DEMO_LOGIN_ENABLED): the seeded accounts, one per role."""
    _require_demo()
    from app.modules.identity.demo import DEMO_COMPANY

    rows = (
        await session.execute(
            select(User.email, User.name, Membership.role)
            .join(Membership, Membership.user_id == User.id)
            .where(Membership.tenant_id == DEMO_TENANT_ID, User.is_active.is_(True))
        )
    ).all()
    found = {email: (name, role) for email, name, role in rows}
    return DemoAccountsOut(
        company=DEMO_COMPANY,
        accounts=[
            DemoAccountOut(email=email, name=found[email][0], role=found[email][1])
            for email, _, _ in DEMO_ACCOUNTS
            if email in found
        ],
    )


@auth_router.post("/demo-login", response_model=TokenOut | MfaChallengeOut, include_in_schema=False)
async def demo_login(
    body: DemoLoginIn, request: Request, session: AsyncSession = Depends(get_control_session)
):
    """Local demo only: sign in to a seeded demo account without its password."""
    _require_demo()
    await login_limiter.hit(f"demo:{client_ip(request)}")
    return await service.demo_login(session, str(body.email), _client(request))


@auth_router.post("/login/verify", response_model=TokenOut)
async def login_verify(
    body: LoginVerifyIn, request: Request, session: AsyncSession = Depends(get_control_session)
):
    """Second sign-in step: a 6-digit authenticator code or a recovery code."""
    return await service.login_verify(session, body.mfa_token, body.code, _client(request))


@auth_router.post("/refresh", response_model=TokenOut)
async def refresh(
    body: RefreshIn, request: Request, session: AsyncSession = Depends(get_control_session)
):
    return await service.refresh(session, body.refresh_token, _client(request))


@auth_router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(body: RefreshIn, session: AsyncSession = Depends(get_control_session)) -> Response:
    await service.logout(session, body.refresh_token)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@auth_router.post("/password/forgot", status_code=status.HTTP_202_ACCEPTED)
async def forgot_password(
    body: ForgotIn,
    request: Request,
    session: AsyncSession = Depends(get_control_session),
    sender: EmailSender = Depends(get_email_sender),
) -> dict[str, str]:
    await reset_limiter.hit(f"reset:{service.normalize_email(body.email)}")
    await service.request_password_reset(session, body.email, sender, _client(request))
    return {"status": "If that email has an account, a reset link is on its way."}


@auth_router.post("/password/reset", status_code=status.HTTP_204_NO_CONTENT)
async def reset_password(
    body: ResetIn, request: Request, session: AsyncSession = Depends(get_control_session)
) -> Response:
    await service.reset_password(session, body.token, body.password, _client(request))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@auth_router.get("/invitations/{token}", response_model=InvitePreviewOut)
async def preview_invitation(token: str, session: AsyncSession = Depends(get_control_session)):
    inv, org, inviter, existing = await service.preview_invitation(session, token)
    return InvitePreviewOut(
        organization_name=org.name,
        email=inv.email,
        role=inv.role,
        invited_by=inviter.name if inviter else "A teammate",
        existing_account=existing,
    )


@auth_router.post("/invitations/accept", response_model=TokenOut)
async def accept_invitation(
    body: AcceptInviteIn, request: Request, session: AsyncSession = Depends(get_control_session)
):
    await login_limiter.hit(f"invite:{client_ip(request)}")
    return await service.accept_invitation(
        session, body.token, body.password, body.name, _client(request), body.code
    )


# ---------------------------------------------------------------- /v1/auth (signed in)


@auth_router.get("/me", response_model=MeOut)
async def me(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_control_session),
):
    user, current, memberships = await service.me(session, tenant.user_id, tenant.tenant_id)
    return MeOut(
        user=UserOut.model_validate(user),
        organization=OrgOut.model_validate(current.organization),
        role=current.role,
        workspaces=[
            WorkspaceOut(tenant_id=m.tenant_id, name=m.organization.name, role=m.role)
            for m in memberships
        ],
        two_factor_enabled=user.two_factor_enabled,
        two_factor_setup_required=not tenant.two_factor_ok,
        access=access.areas_for(str(current.role)),
    )


# ---------------------------------------------------------------- two-factor (signed in)


@auth_router.get("/two-factor", response_model=TwoFactorStatusOut)
async def two_factor_status(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_control_session),
):
    user, _, _ = await service.me(session, tenant.user_id, tenant.tenant_id)
    return TwoFactorStatusOut(
        enabled=user.two_factor_enabled,
        enabled_at=user.totp_enabled_at,
        recovery_codes_remaining=await service.recovery_codes_remaining(session, user.id),
        required_by=await service._workspaces_requiring_two_factor(session, user.id),
    )


@auth_router.post("/two-factor/setup", response_model=TwoFactorSetupOut)
async def two_factor_setup(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_control_session),
):
    """Start enrollment: returns a new secret and an otpauth:// URI to show as a QR code."""
    secret, uri = await service.start_two_factor_setup(session, tenant.user_id)
    return TwoFactorSetupOut(secret=secret, otpauth_uri=uri)


@auth_router.post("/two-factor/enable", response_model=RecoveryCodesOut)
async def two_factor_enable(
    body: TwoFactorCodeIn,
    request: Request,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_control_session),
):
    """Confirm the authenticator works. Returns 10 recovery codes, shown only this once."""
    await mfa_limiter.hit(f"mfa:{tenant.user_id}")
    codes = await service.enable_two_factor(
        session, tenant.user_id, tenant.tenant_id, body.code, _client(request)
    )
    return RecoveryCodesOut(recovery_codes=codes)


@auth_router.post("/two-factor/disable", status_code=status.HTTP_204_NO_CONTENT)
async def two_factor_disable(
    body: TwoFactorDisableIn,
    request: Request,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_control_session),
) -> Response:
    await mfa_limiter.hit(f"mfa:{tenant.user_id}")
    await service.disable_two_factor(
        session, tenant.user_id, tenant.tenant_id, body.password, body.code, _client(request)
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@auth_router.post("/two-factor/recovery-codes", response_model=RecoveryCodesOut)
async def two_factor_new_recovery_codes(
    body: TwoFactorCodeIn,
    request: Request,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_control_session),
):
    """Replace all recovery codes (the old ones stop working)."""
    await mfa_limiter.hit(f"mfa:{tenant.user_id}")
    codes = await service.regenerate_recovery_codes(
        session, tenant.user_id, tenant.tenant_id, body.code, _client(request)
    )
    return RecoveryCodesOut(recovery_codes=codes)


@auth_router.post("/switch", response_model=TokenOut)
async def switch_workspace(
    body: SwitchIn,
    request: Request,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_control_session),
):
    return await service.switch_workspace(
        session, tenant.user_id, tenant.session_id, body.tenant_id, _client(request)
    )


@auth_router.get("/sessions", response_model=list[SessionOut])
async def my_sessions(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_control_session),
):
    rows = await service.list_sessions(session, tenant.user_id, tenant.tenant_id)
    return [
        SessionOut(
            id=s.id,
            user_agent=s.user_agent,
            ip=s.ip,
            created_at=s.created_at,
            last_used_at=s.last_used_at,
            current=s.id == tenant.session_id,
        )
        for s in rows
    ]


@auth_router.delete("/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_session(
    session_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_control_session),
) -> Response:
    await service.revoke_sessions(session, tenant.user_id, tenant.tenant_id, session_id=session_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@auth_router.post("/sessions/revoke-others")
async def revoke_other_sessions(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_control_session),
) -> dict[str, int]:
    count = await service.revoke_sessions(
        session, tenant.user_id, tenant.tenant_id, except_id=tenant.session_id
    )
    return {"revoked": count}


# ---------------------------------------------------------------- /v1/org


@org_router.get("", response_model=OrgDetailOut)
async def get_org(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_control_session),
):
    org, members, pending = await service.organization_detail(session, tenant.tenant_id)
    return OrgDetailOut(
        id=org.id,
        name=org.name,
        slug=org.slug,
        created_at=org.created_at,
        member_count=members,
        pending_invitations=pending,
    )


@org_router.patch("", response_model=OrgOut)
async def update_org(
    body: OrgUpdate,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_control_session),
):
    org = None
    if body.name is not None:
        org = await service.rename_organization(
            session, tenant.tenant_id, body.name, tenant.user_id
        )
    if body.require_two_factor is not None:
        org = await service.set_require_two_factor(
            session, tenant.tenant_id, body.require_two_factor, tenant.user_id
        )
    if body.require_portal_two_factor is not None:
        org = await service.set_require_portal_two_factor(
            session, tenant.tenant_id, body.require_portal_two_factor, tenant.user_id
        )
    if org is None:
        org, _, _ = await service.organization_detail(session, tenant.tenant_id)
    return org


@org_router.get("/members", response_model=list[MemberOut])
async def members(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_control_session),
):
    return [
        MemberOut(
            user_id=user.id,
            name=user.name,
            email=user.email,
            role=m.role,
            joined_at=m.created_at,
            last_active_at=last,
            is_you=user.id == tenant.user_id,
            two_factor_enabled=user.two_factor_enabled,
        )
        for m, user, last in await service.list_members(session, tenant.tenant_id)
    ]


@org_router.patch("/members/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def change_role(
    user_id: uuid.UUID,
    body: RoleUpdate,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_control_session),
) -> Response:
    await service.change_role(session, tenant.tenant_id, user_id, body.role, tenant.user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@org_router.delete("/members/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_member(
    user_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_control_session),
) -> Response:
    await service.remove_member(session, tenant.tenant_id, user_id, tenant.user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@org_router.get("/invitations", response_model=list[InvitationOut])
async def invitations(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_control_session),
):
    return [
        InvitationOut(
            id=inv.id,
            email=inv.email,
            role=inv.role,
            invited_by=inviter or "A teammate",
            created_at=inv.created_at,
            expires_at=inv.expires_at,
            status="pending" if _aware(inv.expires_at) > utcnow() else "expired",
        )
        for inv, inviter in await service.list_invitations(session, tenant.tenant_id)
    ]


@org_router.post("/invitations", response_model=InvitationOut, status_code=201)
async def create_invitation(
    body: InvitationIn,
    request: Request,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_control_session),
    sender: EmailSender = Depends(get_email_sender),
):
    inv = await service.invite(
        session, tenant.tenant_id, tenant.user_id, body.email, body.role, sender, _client(request)
    )
    return InvitationOut(
        id=inv.id,
        email=inv.email,
        role=inv.role,
        invited_by="You",
        created_at=inv.created_at,
        expires_at=inv.expires_at,
        status="pending",
    )


@org_router.delete("/invitations/{invitation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_invitation(
    invitation_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_control_session),
) -> Response:
    await service.revoke_invitation(session, tenant.tenant_id, invitation_id, tenant.user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@org_router.get("/events", response_model=list[AuthEventOut])
async def security_events(
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_control_session),
):
    events, names = await service.list_events(session, tenant.tenant_id)
    return [
        AuthEventOut(
            kind=e.kind,
            user_name=names.get(e.user_id),
            actor_name=names.get(e.actor_id),
            detail=e.detail,
            ip=e.ip,
            created_at=e.created_at,
        )
        for e in events
    ]


# ---------------------------------------------------------------- /v1/dev (local only)


@dev_router.get("/mailbox")
async def dev_mailbox() -> list[dict]:
    """Emails the API would have sent. Mounted only when APP_ENV is local or test."""
    return [
        {"to": m.to, "subject": m.subject, "text": m.text, "link": m.link, "sent_at": m.sent_at}
        for m in get_dev_mailbox().messages
    ]


def include_routers(app) -> None:
    app.include_router(auth_router)
    app.include_router(org_router)
    if get_settings().is_local:
        app.include_router(dev_router)
