"""Customer portal API.

/v1/portal/...        what a signed-in portal user sees: only their own customer's shipments,
                      store orders and stock, read-only. Portal tokens work nowhere else, and
                      staff tokens and API keys don't work here.
/v1/customers/{id}/portal-users   staff give and remove portal access for a customer.
"""

import csv
import io
import re
import uuid
from collections import defaultdict
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_control_session, open_tenant_session, utcnow
from app.core.email import EmailSender, get_email_sender
from app.core.errors import DomainError, NotFound
from app.core.files import IMAGES, PDF, file_route
from app.core.outbox import Actor, describe_client, record_event, set_actor
from app.core.ratelimit import RateLimiter, client_ip, login_limiter, mfa_limiter, reset_limiter
from app.core.storage import get_storage
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.bookings import service as bookings
from app.modules.bookings.api import BookingStopOut, requests_out
from app.modules.bookings.models import BookingRequest, BookingStatus
from app.modules.bookings.service import BookingRequestIn
from app.modules.crm import service as crm
from app.modules.crm.models import Customer
from app.modules.documents.models import Document, DocumentKind, DocumentStatus
from app.modules.identity.demo import (
    DEMO_PORTAL_ACCOUNTS,
    DEMO_PORTAL_EMAILS,
    DEMO_TENANT_ID,
    demo_login_enabled,
)
from app.modules.identity.models import OPERATOR_ROLES, Organization
from app.modules.identity.provisioning import WorkspaceUnavailable, tenant_db_for
from app.modules.identity.schemas import NewPassword
from app.modules.iot.service import SENSOR_EVENT
from app.modules.orders.models import ChannelOrder, OrderStatus, SalesChannel
from app.modules.portal import alerts
from app.modules.portal import service as portal
from app.modules.portal.models import PortalUser
from app.modules.returns import service as returns
from app.modules.returns.models import OPEN_STATUSES as RETURN_OPEN
from app.modules.returns.models import ReturnReason, ReturnRequest
from app.modules.shipments import labels
from app.modules.shipments.models import Shipment, ShipmentEvent, ShipmentStatus
from app.modules.tracking.public import EVENT_LABELS, PublicTemperature
from app.modules.tracking.share import share_url
from app.modules.warehouse import service as wh
from app.modules.warehouse.models import Bin, Product, Warehouse
from app.modules.workspace import service as workspace
from app.modules.workspace.models import Location

router = APIRouter(prefix="/v1/portal", tags=["portal"])
staff_router = APIRouter(prefix="/v1/customers", tags=["customers"])
operators_only = require_role(OPERATOR_ROLES)
_bearer = HTTPBearer(auto_error=False, description="A customer portal session token")
portal_read_limiter = RateLimiter("portal", limit=600, window_seconds=10 * 60)
HIDDEN = (ShipmentStatus.DRAFT,)  # not booked yet: the company's own working state
DONE = (ShipmentStatus.DELIVERED, ShipmentStatus.CANCELLED, ShipmentStatus.FAILED)
# What a customer may download: never freight invoices or rate confirmations (prices).
PORTAL_DOCS = (DocumentKind.PROOF_OF_DELIVERY, DocumentKind.BILL_OF_LADING)


# ---------------------------------------------------------------- schemas


class PortalBrandOut(BaseModel):
    color: str = Field(description="#rrggbb for buttons and links; empty for the default")
    logo_version: str = Field(description="Empty when there's no logo; changes with the logo")
    phone: str
    email: str = Field(description="Where customer questions go")
    website: str


class PortalCompanyOut(BaseModel):
    company: str = Field(description="The name customers know: the sender name, else the company")
    slug: str
    brand: PortalBrandOut


class PortalLoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class PortalForgotIn(BaseModel):
    email: EmailStr


class PortalSetPasswordIn(BaseModel):
    password: NewPassword
    name: str | None = Field(default=None, max_length=160)
    code: str | None = Field(
        default=None,
        max_length=20,
        description="With two-step verification on: an authenticator or recovery code",
    )


class PortalChallengeOut(BaseModel):
    mfa_required: Literal[True] = True
    mfa_token: str = Field(description="Send it with a code to /login/verify (5 minutes)")


class PortalVerifyIn(BaseModel):
    mfa_token: str = Field(min_length=10, max_length=2000)
    code: str = Field(min_length=6, max_length=20)


class PortalTwoStepOut(BaseModel):
    enabled: bool
    recovery_codes_left: int
    required: bool = Field(default=False, description="The company requires it (it can't be off)")


class PortalTwoStepSetupOut(BaseModel):
    secret: str = Field(description="For typing into the app when the QR code can't be scanned")
    otpauth_uri: str


class PortalCodeIn(BaseModel):
    code: str = Field(min_length=6, max_length=20)


class PortalDisableIn(PortalCodeIn):
    password: str = Field(min_length=1, max_length=128)


class PortalRecoveryCodesOut(BaseModel):
    recovery_codes: list[str] = Field(description="Shown once; each works once")


class PortalLinkOut(BaseModel):
    email: str
    name: str
    company: str
    slug: str
    purpose: str = Field(description="invite: first password; reset: a new one")
    two_factor: bool = Field(description="A code is needed too (two-step verification is on)")


class PortalSessionOut(BaseModel):
    access_token: str
    expires_in: int
    slug: str


class PortalMeOut(BaseModel):
    name: str
    email: str
    customer_name: str
    company: str
    slug: str
    brand: PortalBrandOut
    two_factor_setup_required: bool = Field(
        description="The company requires two-step verification and it isn't on yet"
    )


class PortalOverviewOut(BaseModel):
    active_shipments: int
    delivered_30d: int
    on_time_30d: float | None = Field(description="Share delivered by the end of the window")
    open_orders: int
    products: int
    low_stock: int
    pending_requests: int = Field(description="Booking requests waiting for the team")


class PortalShipmentOut(BaseModel):
    id: uuid.UUID
    number: str
    reference: str
    status: ShipmentStatus
    origin_city: str
    origin_region: str
    destination_name: str
    destination_city: str
    destination_region: str
    delivery_window_start: datetime
    delivery_window_end: datetime
    eta: datetime | None
    delivered_at: datetime | None
    carrier: str
    tracking_number: str


class PortalShipmentPage(BaseModel):
    items: list[PortalShipmentOut]
    total: int


class PortalEventOut(BaseModel):
    description: str
    location: str
    occurred_at: datetime


class PortalShipmentDetail(PortalShipmentOut):
    origin_name: str
    origin_line1: str
    origin_postal_code: str
    destination_line1: str
    destination_postal_code: str
    pickup_window_start: datetime
    pickup_window_end: datetime
    pallets: int
    weight_lb: int
    commodity: str
    service: str
    tracking_url: str = Field(description="The public tracking page, to share with the receiver")
    temperature: PublicTemperature | None
    events: list[PortalEventOut] = Field(description="Newest first")
    documents: list["PortalDocumentOut"] = Field(
        description="Proof of delivery and bills of lading (never freight invoices or rates)"
    )
    has_label: bool = Field(description="An active shipping label can be downloaded")
    has_commercial_invoice: bool = Field(description="The customs invoice filed with the label")
    returns: list["PortalReturnOut"]
    can_request_return: bool = Field(description="Delivered, inside the return window, none open")
    return_window_ends: datetime | None
    returnable_items: list["PortalReturnItem"]


class PortalReturnItem(BaseModel):
    title: str
    quantity: int = Field(ge=1, le=100_000)


class PortalReturnOut(BaseModel):
    number: str
    status: str = Field(description="requested, approved, label_created, received or rejected")
    reason: str
    items: list[PortalReturnItem]
    notes: str
    decision_note: str
    created_at: datetime


class PortalReturnIn(BaseModel):
    reason: ReturnReason
    notes: str = Field(default="", max_length=2000)
    items: list[PortalReturnItem] | None = Field(
        default=None, description="Which items and how many; all of them when left out"
    )


class PortalBookingOut(BaseModel):
    id: uuid.UUID
    number: str
    status: BookingStatus
    customer_reference: str
    pickup: BookingStopOut
    delivery: BookingStopOut
    pallets: int
    weight_lb: int
    commodity: str
    notes: str
    shipment_id: uuid.UUID | None = Field(description="Set once the team booked it")
    shipment_number: str
    decision_note: str = Field(description="Why it was declined")
    created_at: datetime


class PortalBookingPage(BaseModel):
    items: list[PortalBookingOut]
    total: int


class PortalDocumentOut(BaseModel):
    id: uuid.UUID
    kind: str = Field(description="proof_of_delivery or bill_of_lading")
    filename: str
    content_type: str
    size_bytes: int
    created_at: datetime


class PortalOrderItem(BaseModel):
    sku: str
    title: str
    quantity: int


class PortalOrderOut(BaseModel):
    id: uuid.UUID
    number: str
    store: str
    placed_at: datetime
    ship_to: str
    ship_city: str
    ship_region: str
    status: str = Field(description="open: waiting to ship; shipped; closed (in the store)")
    items: list[PortalOrderItem]
    shipment_id: uuid.UUID | None
    shipment_number: str
    tracking_number: str


class PortalOrderPage(BaseModel):
    items: list[PortalOrderOut]
    total: int


class PortalStockWhere(BaseModel):
    warehouse: str
    on_hand: int


class PortalStockOut(BaseModel):
    sku: str
    name: str
    barcode: str
    on_hand: int
    reserved: int = Field(description="Sold on open orders, not shipped yet")
    available: int
    low_stock_at: int
    low_stock: bool
    warehouses: list[PortalStockWhere]
    is_kit: bool = Field(default=False, description="A bundle: what its parts can make")


class PortalUserOut(BaseModel):
    id: uuid.UUID
    email: str
    name: str
    is_active: bool
    has_password: bool = Field(description="False until they use their invitation link")
    two_factor_enabled: bool
    invited_by: str
    last_login_at: datetime | None
    created_at: datetime


class PortalInviteIn(BaseModel):
    email: EmailStr
    name: str = Field(default="", max_length=160)


# ---------------------------------------------------------------- the signed-in portal user


@dataclass
class PortalCtx:
    session: AsyncSession
    tenant_id: uuid.UUID
    customer_id: uuid.UUID
    user: PortalUser
    session_id: uuid.UUID


class PortalTwoStepRequired(DomainError):
    status_code = 403
    code = "two_factor_required"


# With two-step required but not set up, a portal user may only reach these (to set it up).
SETUP_PATHS = ("/v1/portal/me", "/v1/portal/two-factor", "/v1/portal/sessions")


def _unauthorized(detail: str = "Sign in to the portal") -> HTTPException:
    return HTTPException(
        status.HTTP_401_UNAUTHORIZED, detail, headers={"WWW-Authenticate": "Bearer"}
    )


async def portal_ctx(
    request: Request,
    creds: HTTPAuthorizationCredentials | None = Depends(_bearer),
    control: AsyncSession = Depends(get_control_session),
) -> AsyncIterator[PortalCtx]:
    if creds is None or creds.scheme.lower() != "bearer":
        raise _unauthorized()
    claims = portal.decode_token(creds.credentials)
    if claims is None:
        raise _unauthorized("Portal session expired or invalid")
    u = await portal.active_user(control, claims)
    if u is None:
        raise _unauthorized("Portal session ended")
    await portal.touch(control, claims.session_id)
    org = await control.get(Organization, claims.tenant_id)
    if (
        org is not None
        and org.require_portal_two_factor
        and not u.two_factor_enabled
        and not request.url.path.startswith(SETUP_PATHS)
    ):
        raise PortalTwoStepRequired(
            f"{org.name} requires two-step verification. Set it up to continue."
        )
    await portal_read_limiter.hit(f"user:{u.id}")
    try:
        db_name = await tenant_db_for(control, claims.tenant_id)
    except WorkspaceUnavailable as exc:
        raise _unauthorized("This portal isn't available right now") from exc
    set_actor(
        Actor(
            "customer",
            u.name or u.email,
            str(u.id),
            describe_client(request.headers.get("user-agent", "")),
        )
    )
    async with open_tenant_session(db_name) as session:
        yield PortalCtx(session, claims.tenant_id, claims.customer_id, u, claims.session_id)


def _client(request: Request) -> tuple[str, str]:
    return client_ip(request), request.headers.get("user-agent", "")


# ---------------------------------------------------------------- signing in (no session)


def _brand_out(b: workspace.Brand) -> PortalBrandOut:
    return PortalBrandOut(
        color=b.color, logo_version=b.logo_version, phone=b.phone, email=b.email, website=b.website
    )


async def _db(control: AsyncSession, org: Organization) -> str:
    try:
        return await tenant_db_for(control, org.id)
    except WorkspaceUnavailable as exc:
        raise NotFound("This portal isn't available right now") from exc


async def _org_name(control: AsyncSession, tenant: TenantContext) -> str:
    org = await control.get(Organization, tenant.tenant_id)
    return org.name if org else ""


async def _org(control: AsyncSession, slug: str) -> Organization:
    org = await control.scalar(select(Organization).where(Organization.slug == slug))
    if org is None:
        raise NotFound("No portal here")
    return org


@router.get("/companies/{slug}", response_model=PortalCompanyOut)
async def portal_company(slug: str, control: AsyncSession = Depends(get_control_session)):
    """The company whose portal this is, for the sign-in page."""
    org = await _org(control, slug)
    async with open_tenant_session(await _db(control, org)) as session:
        b = await workspace.brand(session, org.id, org.name)
    return PortalCompanyOut(company=b.name, slug=org.slug, brand=_brand_out(b))


@router.get("/companies/{slug}/logo", **file_route(*IMAGES))
async def portal_logo(slug: str, control: AsyncSession = Depends(get_control_session)):
    """The company's logo for its portal pages (public, like the logo in its emails)."""
    org = await _org(control, slug)
    async with open_tenant_session(await _db(control, org)) as session:
        return await workspace.logo_response(session, org.id)


def _signed_in(s) -> "PortalSessionOut | PortalChallengeOut":
    if isinstance(s, portal.Challenge):
        return PortalChallengeOut(mfa_token=s.token)
    return PortalSessionOut(access_token=s.token, expires_in=s.expires_in, slug=s.org.slug)


@router.post("/companies/{slug}/login", response_model=PortalSessionOut | PortalChallengeOut)
async def portal_login(
    slug: str,
    body: PortalLoginIn,
    request: Request,
    control: AsyncSession = Depends(get_control_session),
):
    ip, agent = _client(request)
    await login_limiter.hit(f"portal:{slug}:{portal.normalize_email(body.email)}:{ip}")
    """Returns a session, or `{mfa_required: true, mfa_token}` when two-step verification
    is on; then send that token with a code to /login/verify."""
    return _signed_in(await portal.login(control, slug, body.email, body.password, ip, agent))


@router.post("/companies/{slug}/login/verify", response_model=PortalSessionOut)
async def portal_login_verify(
    slug: str,
    body: PortalVerifyIn,
    request: Request,
    control: AsyncSession = Depends(get_control_session),
):
    """Second step of signing in: an authenticator code or a recovery code."""
    ip, agent = _client(request)
    s = await portal.verify_login(control, body.mfa_token, body.code, ip, agent)
    return PortalSessionOut(access_token=s.token, expires_in=s.expires_in, slug=s.org.slug)


class PortalDemoAccount(BaseModel):
    email: str
    name: str
    customer_name: str


class PortalDemoIn(BaseModel):
    email: EmailStr


def _require_demo() -> None:
    if not demo_login_enabled():
        raise NotFound("Not found")


@router.get(
    "/companies/{slug}/demo-accounts",
    response_model=list[PortalDemoAccount],
    include_in_schema=False,
)
async def portal_demo_accounts(slug: str, control: AsyncSession = Depends(get_control_session)):
    """Local demo only (DEMO_LOGIN_ENABLED): the seeded portal accounts of the demo company."""
    _require_demo()
    org = await _org(control, slug)
    if org.id != DEMO_TENANT_ID:
        return []
    found = set(
        await control.scalars(
            select(PortalUser.email).where(
                PortalUser.tenant_id == org.id,
                PortalUser.email.in_(DEMO_PORTAL_EMAILS),
                PortalUser.is_active.is_(True),
            )
        )
    )
    return [
        PortalDemoAccount(email=e, name=n, customer_name=c)
        for e, n, c in DEMO_PORTAL_ACCOUNTS
        if e in found
    ]


@router.post(
    "/companies/{slug}/demo-login",
    response_model=PortalSessionOut | PortalChallengeOut,
    include_in_schema=False,
)
async def portal_demo_login(
    slug: str,
    body: PortalDemoIn,
    request: Request,
    control: AsyncSession = Depends(get_control_session),
):
    """Local demo only: sign in to a seeded demo portal account without its password."""
    _require_demo()
    ip, agent = _client(request)
    await login_limiter.hit(f"portal-demo:{ip}")
    return _signed_in(await portal.demo_login(control, slug, str(body.email), ip, agent))


@router.post("/companies/{slug}/forgot-password", status_code=status.HTTP_204_NO_CONTENT)
async def portal_forgot_password(
    slug: str,
    body: PortalForgotIn,
    control: AsyncSession = Depends(get_control_session),
    sender: EmailSender = Depends(get_email_sender),
):
    """Emails a password link when the address has portal access; the answer is the same
    either way, so it can't be used to find out who has access."""
    await reset_limiter.hit(f"portal:{slug}:{portal.normalize_email(body.email)}")
    org = await control.scalar(select(Organization).where(Organization.slug == slug))
    if org is not None:
        async with open_tenant_session(await _db(control, org)) as session:
            b = await workspace.brand(session, org.id, org.name)
        await portal.send_reset(control, sender, slug, body.email, company=b.name, reply_to=b.email)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/links/{token}", response_model=PortalLinkOut)
async def portal_link(
    token: str, request: Request, control: AsyncSession = Depends(get_control_session)
):
    await login_limiter.hit(f"portal-link:{client_ip(request)}")
    u, org, purpose = await portal.preview_link(control, token)
    return PortalLinkOut(
        email=u.email,
        name=u.name,
        company=org.name,
        slug=org.slug,
        purpose=purpose,
        two_factor=u.two_factor_enabled,
    )


@router.post("/links/{token}", response_model=PortalSessionOut)
async def portal_set_password(
    token: str,
    body: PortalSetPasswordIn,
    request: Request,
    control: AsyncSession = Depends(get_control_session),
):
    """Sets the password from an invitation or reset link, and signs in."""
    ip, agent = _client(request)
    await login_limiter.hit(f"portal-link:{ip}")
    s = await portal.set_password(
        control, token, body.password, body.name, ip, agent, code=body.code
    )
    return PortalSessionOut(access_token=s.token, expires_in=s.expires_in, slug=s.org.slug)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def portal_logout(
    creds: HTTPAuthorizationCredentials | None = Depends(_bearer),
    control: AsyncSession = Depends(get_control_session),
):
    claims = portal.decode_token(creds.credentials) if creds else None
    if claims is not None:
        await portal.logout(control, claims.session_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------- what they see


async def _customer(ctx: PortalCtx) -> Customer:
    c = await ctx.session.get(Customer, ctx.customer_id)
    if c is None or c.tenant_id != ctx.tenant_id:
        raise _unauthorized("This portal account no longer has a customer")
    return c


class PortalAlertOut(BaseModel):
    kind: Literal["delivered", "problems", "requests", "low_stock"]
    label: str
    on: bool


class PortalAlertsIn(BaseModel):
    delivered: bool | None = None
    problems: bool | None = None
    requests: bool | None = None
    low_stock: bool | None = None


def _alerts_out(u: PortalUser) -> list[PortalAlertOut]:
    return [
        PortalAlertOut(kind=k, label=label, on=alerts.wants(u, k))  # type: ignore[arg-type]
        for k, label in alerts.KINDS.items()
    ]


@router.get("/alerts", response_model=list[PortalAlertOut])
async def portal_alerts(ctx: PortalCtx = Depends(portal_ctx)):
    """Which email alerts this person gets. All are on until they turn them off."""
    return _alerts_out(ctx.user)


@router.put("/alerts", response_model=list[PortalAlertOut])
async def portal_set_alerts(
    body: PortalAlertsIn,
    ctx: PortalCtx = Depends(portal_ctx),
    control: AsyncSession = Depends(get_control_session),
):
    u = await control.get(PortalUser, ctx.user.id)
    if u is None:
        raise _unauthorized()
    u.alerts = {**(u.alerts or {}), **body.model_dump(exclude_none=True)}
    await control.commit()
    return _alerts_out(u)


class PortalDeviceOut(BaseModel):
    id: uuid.UUID
    device: str = Field(description="Browser and system, e.g. 'Chrome on Windows'")
    ip: str
    signed_in_at: datetime
    last_used_at: datetime
    current: bool = Field(description="The browser making this request")


@router.get("/sessions", response_model=list[PortalDeviceOut])
async def portal_sessions(
    ctx: PortalCtx = Depends(portal_ctx), control: AsyncSession = Depends(get_control_session)
):
    """Browsers signed in to this account, most recently used first."""
    return [
        PortalDeviceOut(
            id=s.id,
            device=describe_client(s.user_agent) if s.user_agent else "Unknown device",
            ip=s.ip,
            signed_in_at=s.created_at,
            last_used_at=s.last_used_at or s.created_at,
            current=s.id == ctx.session_id,
        )
        for s in await portal.active_sessions(control, ctx.user)
    ]


@router.post("/sessions/{session_id}/revoke", status_code=status.HTTP_204_NO_CONTENT)
async def portal_revoke_session(
    session_id: uuid.UUID,
    ctx: PortalCtx = Depends(portal_ctx),
    control: AsyncSession = Depends(get_control_session),
):
    """Signs that browser out at once (this one too, if it's the current session)."""
    await portal.revoke_session(control, ctx.user, session_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


class PortalRevokedOut(BaseModel):
    revoked: int


@router.post("/sessions/revoke-others", response_model=PortalRevokedOut)
async def portal_revoke_others(
    ctx: PortalCtx = Depends(portal_ctx), control: AsyncSession = Depends(get_control_session)
):
    """Signs out every other browser; this one stays signed in."""
    return PortalRevokedOut(revoked=await portal.revoke_others(control, ctx.user, ctx.session_id))


@router.get("/two-factor", response_model=PortalTwoStepOut)
async def portal_two_factor(
    ctx: PortalCtx = Depends(portal_ctx), control: AsyncSession = Depends(get_control_session)
):
    org = await control.get(Organization, ctx.tenant_id)
    return PortalTwoStepOut(
        required=bool(org and org.require_portal_two_factor),
        enabled=ctx.user.two_factor_enabled,
        recovery_codes_left=await portal.recovery_codes_left(control, ctx.user)
        if ctx.user.two_factor_enabled
        else 0,
    )


@router.post("/two-factor/setup", response_model=PortalTwoStepSetupOut)
async def portal_two_factor_setup(
    ctx: PortalCtx = Depends(portal_ctx), control: AsyncSession = Depends(get_control_session)
):
    """A new authenticator secret; nothing changes until /enable confirms a code from it."""
    org = await control.get(Organization, ctx.tenant_id)
    b = await workspace.brand(ctx.session, ctx.tenant_id, org.name if org else "")
    secret, uri = await portal.start_setup(control, ctx.user, b.name)
    return PortalTwoStepSetupOut(secret=secret, otpauth_uri=uri)


@router.post("/two-factor/enable", response_model=PortalRecoveryCodesOut)
async def portal_two_factor_enable(
    body: PortalCodeIn,
    ctx: PortalCtx = Depends(portal_ctx),
    control: AsyncSession = Depends(get_control_session),
):
    await mfa_limiter.hit(f"portal-mfa:{ctx.user.id}")
    return PortalRecoveryCodesOut(recovery_codes=await portal.enable(control, ctx.user, body.code))


@router.post("/two-factor/disable", response_model=PortalTwoStepOut)
async def portal_two_factor_disable(
    body: PortalDisableIn,
    ctx: PortalCtx = Depends(portal_ctx),
    control: AsyncSession = Depends(get_control_session),
):
    await mfa_limiter.hit(f"portal-mfa:{ctx.user.id}")
    await portal.disable(control, ctx.user, body.password, body.code)
    return PortalTwoStepOut(enabled=False, recovery_codes_left=0)


@router.post("/two-factor/recovery-codes", response_model=PortalRecoveryCodesOut)
async def portal_new_recovery_codes(
    body: PortalCodeIn,
    ctx: PortalCtx = Depends(portal_ctx),
    control: AsyncSession = Depends(get_control_session),
):
    """New recovery codes; the old ones stop working."""
    await mfa_limiter.hit(f"portal-mfa:{ctx.user.id}")
    codes = await portal.regenerate_codes(control, ctx.user, body.code)
    return PortalRecoveryCodesOut(recovery_codes=codes)


@router.get("/me", response_model=PortalMeOut)
async def portal_me(
    ctx: PortalCtx = Depends(portal_ctx), control: AsyncSession = Depends(get_control_session)
):
    c = await _customer(ctx)
    org = await control.get(Organization, ctx.tenant_id)
    b = await workspace.brand(ctx.session, ctx.tenant_id, org.name if org else "")
    return PortalMeOut(
        name=ctx.user.name,
        email=ctx.user.email,
        customer_name=c.name,
        company=b.name,
        slug=org.slug if org else "",
        brand=_brand_out(b),
        two_factor_setup_required=bool(
            org and org.require_portal_two_factor and not ctx.user.two_factor_enabled
        ),
    )


def _orders_q(ctx: PortalCtx):
    return (
        select(ChannelOrder, SalesChannel.name)
        .join(SalesChannel, SalesChannel.id == ChannelOrder.store_id)
        .where(ChannelOrder.tenant_id == ctx.tenant_id, SalesChannel.customer_id == ctx.customer_id)
    )


async def _delivered_at(session: AsyncSession, ids: list[uuid.UUID]) -> dict[uuid.UUID, datetime]:
    if not ids:
        return {}
    rows = await session.execute(
        select(ShipmentEvent.shipment_id, func.max(ShipmentEvent.occurred_at))
        .where(
            ShipmentEvent.shipment_id.in_(ids),
            ShipmentEvent.status == ShipmentStatus.DELIVERED,
        )
        .group_by(ShipmentEvent.shipment_id)
    )
    return {sid: at for sid, at in rows.all()}


@router.get("/overview", response_model=PortalOverviewOut)
async def portal_overview(ctx: PortalCtx = Depends(portal_ctx)):
    session, t, cid = ctx.session, ctx.tenant_id, ctx.customer_id
    mine = (Shipment.tenant_id == t, Shipment.customer_id == cid)
    active = await session.scalar(
        select(func.count()).where(*mine, Shipment.status.not_in([*HIDDEN, *DONE]))
    )
    since = utcnow() - timedelta(days=30)
    delivered = list(
        (
            await session.execute(
                select(Shipment.id, Shipment.delivery_window_end).where(
                    *mine, Shipment.status == ShipmentStatus.DELIVERED
                )
            )
        ).all()
    )
    at = await _delivered_at(session, [sid for sid, _ in delivered])
    recent = [(sid, end) for sid, end in delivered if sid in at and at[sid] >= since]
    on_time = sum(1 for sid, end in recent if at[sid] <= end)
    open_orders = await session.scalar(
        select(func.count()).select_from(
            _orders_q(ctx).where(ChannelOrder.status == OrderStatus.OPEN).subquery()
        )
    )
    products = list(
        await session.scalars(
            select(Product).where(
                Product.tenant_id == t, Product.customer_id == cid, Product.is_active.is_(True)
            )
        )
    )
    levels = await wh.stock_for(session, t, products)
    pending = await session.scalar(
        select(func.count()).where(
            BookingRequest.tenant_id == t,
            BookingRequest.customer_id == cid,
            BookingRequest.status == BookingStatus.PENDING,
        )
    )
    return PortalOverviewOut(
        pending_requests=pending or 0,
        active_shipments=active or 0,
        delivered_30d=len(recent),
        on_time_30d=round(on_time / len(recent), 4) if recent else None,
        open_orders=open_orders or 0,
        products=len(products),
        low_stock=sum(1 for p in products if wh.low_stock(p, levels[p.id])),
    )


def _shipment_out(s: Shipment, delivered_at: datetime | None) -> dict:
    return {
        "id": s.id,
        "number": s.number,
        "reference": s.customer_reference,
        "status": ShipmentStatus(s.status),
        "origin_city": s.origin_city,
        "origin_region": s.origin_region,
        "destination_name": s.destination_name,
        "destination_city": s.destination_city,
        "destination_region": s.destination_region,
        "delivery_window_start": s.delivery_window_start,
        "delivery_window_end": s.delivery_window_end,
        "eta": s.eta,
        "delivered_at": delivered_at,
        "carrier": s.carrier,
        "tracking_number": s.tracking_number,
    }


def _shipments_query(ctx: PortalCtx, view: str, q: str | None):
    stmt = select(Shipment).where(
        Shipment.tenant_id == ctx.tenant_id,
        Shipment.customer_id == ctx.customer_id,
        Shipment.status.not_in(HIDDEN),
    )
    if view == "active":
        stmt = stmt.where(Shipment.status.not_in(DONE))
    elif view == "delivered":
        stmt = stmt.where(Shipment.status == ShipmentStatus.DELIVERED)
    if q and q.strip():
        like = f"%{q.strip().lower()}%"
        stmt = stmt.where(
            func.lower(Shipment.number).like(like)
            | func.lower(Shipment.customer_reference).like(like)
            | func.lower(Shipment.tracking_number).like(like)
            | func.lower(Shipment.destination_name).like(like)
            | func.lower(Shipment.destination_city).like(like)
        )
    order = (
        Shipment.delivery_window_end.desc()
        if view != "active"
        else Shipment.delivery_window_start.asc()
    )
    return stmt, order


async def _one(ctx: PortalCtx, shipment_id: uuid.UUID) -> Shipment:
    """One of this customer's shipments (never another customer's: those are a 404)."""
    s = await ctx.session.scalar(
        select(Shipment).where(
            Shipment.tenant_id == ctx.tenant_id,
            Shipment.customer_id == ctx.customer_id,
            Shipment.id == shipment_id,
            Shipment.status.not_in(HIDDEN),
        )
    )
    if s is None:
        raise NotFound("Shipment not found")
    return s


def _docs_query(ctx: PortalCtx, s: Shipment):
    return select(Document).where(
        Document.tenant_id == ctx.tenant_id,
        Document.shipment_id == s.id,
        Document.kind.in_(PORTAL_DOCS),
        Document.status.not_in([DocumentStatus.REQUESTED, DocumentStatus.REJECTED]),
        Document.storage_key != "",
    )


def _file(data: bytes, content_type: str, filename: str, inline: bool = True) -> Response:
    safe = re.sub(r"[^\w.\- ]+", "_", filename)[:150] or "file"
    return Response(
        data,
        media_type=content_type,
        headers={
            "Content-Disposition": f'{"inline" if inline else "attachment"}; filename="{safe}"',
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


def _cell(value: object) -> object:
    """Keeps spreadsheet apps from running a cell as a formula."""
    if isinstance(value, str) and value[:1] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{value}"
    return value


def _csv(header: list[str], rows: list[list[object]], filename: str) -> Response:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(header)
    for r in rows:
        w.writerow([_cell("" if v is None else v) for v in r])
    return Response(
        buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "private, no-store",
        },
    )


@router.get("/shipments.csv", **file_route("text/csv"))
async def portal_shipments_csv(
    view: Literal["active", "delivered", "all"] = "all",
    q: str | None = Query(default=None, max_length=100),
    ctx: PortalCtx = Depends(portal_ctx),
):
    """The shipments of a view as a spreadsheet (up to 10,000, newest first)."""
    stmt, order = _shipments_query(ctx, view, q)
    rows = list(await ctx.session.scalars(stmt.order_by(order, Shipment.number).limit(10_000)))
    at = await _delivered_at(ctx.session, [s.id for s in rows])
    return _csv(
        [
            "Shipment",
            "Your reference",
            "Status",
            "From",
            "To",
            "To city",
            "To state",
            "Delivery window start",
            "Delivery window end",
            "Delivered at",
            "Carrier",
            "Service",
            "Tracking number",
            "Pallets",
            "Weight (lb)",
        ],
        [
            [
                s.number,
                s.customer_reference,
                EVENT_LABELS.get(ShipmentStatus(s.status), str(s.status)),
                f"{s.origin_city}, {s.origin_region}",
                s.destination_name,
                s.destination_city,
                s.destination_region,
                s.delivery_window_start.isoformat(),
                s.delivery_window_end.isoformat(),
                at[s.id].isoformat() if s.id in at else "",
                s.carrier,
                s.service,
                s.tracking_number,
                s.pallets,
                s.weight_lb,
            ]
            for s in rows
        ],
        "shipments.csv",
    )


@router.get("/shipments", response_model=PortalShipmentPage)
async def portal_shipments(
    view: Literal["active", "delivered", "all"] = "active",
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=100_000),
    ctx: PortalCtx = Depends(portal_ctx),
):
    stmt, order = _shipments_query(ctx, view, q)
    total = await ctx.session.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = list(
        await ctx.session.scalars(stmt.order_by(order, Shipment.number).limit(limit).offset(offset))
    )
    at = await _delivered_at(ctx.session, [s.id for s in rows])
    return PortalShipmentPage(
        items=[PortalShipmentOut(**_shipment_out(s, at.get(s.id))) for s in rows], total=total or 0
    )


@router.get("/shipments/{shipment_id}", response_model=PortalShipmentDetail)
async def portal_shipment(shipment_id: uuid.UUID, ctx: PortalCtx = Depends(portal_ctx)):
    s = await _one(ctx, shipment_id)
    docs = list(await ctx.session.scalars(_docs_query(ctx, s).order_by(Document.created_at)))
    events = sorted(
        (e for e in s.events if not (e.external_key or "").startswith(SENSOR_EVENT)),
        key=lambda e: e.occurred_at,
        reverse=True,
    )
    delivered = next((e.occurred_at for e in events if e.status == ShipmentStatus.DELIVERED), None)
    temperature = None
    if s.temp_min_c is not None or s.temp_max_c is not None:
        from app.modules.iot import service as iot

        summary, _ = await iot.summary(ctx.session, s)
        if summary.readings:
            temperature = PublicTemperature(
                min_c=s.temp_min_c,
                max_c=s.temp_max_c,
                readings=summary.readings,
                kept_in_range=not summary.excursions,
                minutes_out_of_range=summary.minutes_out,
            )
    return PortalShipmentDetail(
        **_shipment_out(s, delivered),
        origin_name=s.origin_name,
        origin_line1=s.origin_line1,
        origin_postal_code=s.origin_postal_code,
        destination_line1=s.destination_line1,
        destination_postal_code=s.destination_postal_code,
        pickup_window_start=s.pickup_window_start,
        pickup_window_end=s.pickup_window_end,
        pallets=s.pallets,
        weight_lb=s.weight_lb,
        commodity=s.commodity,
        service=s.service,
        tracking_url=share_url(ctx.tenant_id, s.id),
        temperature=temperature,
        documents=[
            PortalDocumentOut(
                id=d.id,
                kind=str(d.kind),
                filename=d.filename,
                content_type=d.content_type,
                size_bytes=d.size_bytes,
                created_at=d.created_at,
            )
            for d in docs
        ],
        has_label=bool(s.label_key and s.label_created_at and not s.label_voided_at),
        has_commercial_invoice=bool(
            s.customs_invoice_key and s.label_created_at and not s.label_voided_at
        ),
        **(await _returns_part(ctx, s)),
        # Described by status only: staff notes and assignment events can name people.
        events=[
            PortalEventOut(
                description=EVENT_LABELS.get(ShipmentStatus(e.status), "Update"),
                location=e.location,
                occurred_at=e.occurred_at,
            )
            for e in events
        ],
    )


@router.get("/shipments/{shipment_id}/documents/{document_id}", **file_route(PDF, *IMAGES))
async def portal_document(
    shipment_id: uuid.UUID, document_id: uuid.UUID, ctx: PortalCtx = Depends(portal_ctx)
):
    s = await _one(ctx, shipment_id)
    d = await ctx.session.scalar(_docs_query(ctx, s).where(Document.id == document_id))
    if d is None:
        raise NotFound("Document not found")
    return _file(await get_storage().get(d.storage_key), d.content_type, d.filename)


@router.get("/shipments/{shipment_id}/label", **file_route(PDF, "text/plain"))
async def portal_label(shipment_id: uuid.UUID, ctx: PortalCtx = Depends(portal_ctx)):
    s = await _one(ctx, shipment_id)
    if not s.label_key or not s.label_created_at or s.label_voided_at:
        raise NotFound("This shipment has no label")
    data, content_type, filename = await labels.label_file(s)
    return _file(data, content_type, filename)


@router.get("/shipments/{shipment_id}/commercial-invoice", **file_route(PDF))
async def portal_commercial_invoice(shipment_id: uuid.UUID, ctx: PortalCtx = Depends(portal_ctx)):
    s = await _one(ctx, shipment_id)
    if not s.customs_invoice_key or not s.label_created_at or s.label_voided_at:
        raise NotFound("This shipment has no commercial invoice")
    data = await get_storage().get(s.customs_invoice_key)
    return _file(data, "application/pdf", f"{s.number}-commercial-invoice.pdf")


@router.get("/shipments/{shipment_id}/temperature-log", **file_route(PDF))
async def portal_temperature_log(
    shipment_id: uuid.UUID,
    ctx: PortalCtx = Depends(portal_ctx),
    control: AsyncSession = Depends(get_control_session),
):
    """The shipment's temperature log (range, chart, excursions and every reading): the same
    record the team downloads, for shipments with a range and readings."""
    from app.modules.iot.api import temperature_log
    from app.modules.iot.models import Reading

    s = await _one(ctx, shipment_id)
    has = await ctx.session.scalar(select(Reading.id).where(Reading.shipment_id == s.id).limit(1))
    if (s.temp_min_c is None and s.temp_max_c is None) or has is None:
        raise NotFound("This shipment has no temperature record")
    data, filename = await temperature_log(ctx.session, control, ctx.tenant_id, s)
    return _file(data, "application/pdf", filename)


def _return_out(r: ReturnRequest) -> PortalReturnOut:
    return PortalReturnOut(
        number=r.number,
        status=str(r.status),
        reason=str(r.reason),
        items=[PortalReturnItem(title=i["title"], quantity=int(i["quantity"])) for i in r.items],
        notes=r.notes,
        decision_note=r.decision_note,
        created_at=r.created_at,
    )


async def _returns_part(ctx: PortalCtx, s: Shipment) -> dict:
    rows = await returns.returns_for_shipment(ctx.session, ctx.tenant_id, s.id)
    window = returns.return_window_ends(s) if s.status == ShipmentStatus.DELIVERED else None
    is_return = await returns.return_for_return_shipment(ctx.session, ctx.tenant_id, s.id)
    can = (
        window is not None
        and utcnow() <= window
        and is_return is None
        and not any(r.status in RETURN_OPEN for r in rows)
    )
    return {
        "returns": [_return_out(r) for r in rows],
        "can_request_return": can,
        "return_window_ends": window,
        "returnable_items": [
            PortalReturnItem(title=i["title"], quantity=int(i["quantity"]))
            for i in await returns.returnable_items(ctx.session, ctx.tenant_id, s)
        ]
        if can
        else [],
    }


@router.post("/shipments/{shipment_id}/returns", response_model=PortalReturnOut, status_code=201)
async def portal_request_return(
    shipment_id: uuid.UUID,
    body: PortalReturnIn,
    ctx: PortalCtx = Depends(portal_ctx),
    control: AsyncSession = Depends(get_control_session),
):
    """Ask for a delivered shipment to come back. The team approves it (a return label is
    then emailed to you) or explains why not."""
    s = await _one(ctx, shipment_id)
    org = await control.get(Organization, ctx.tenant_id)
    b = await workspace.brand(ctx.session, ctx.tenant_id, org.name if org else "")
    rr = await returns.create_return(
        ctx.session,
        ctx.tenant_id,
        s,
        reason=body.reason,
        notes=body.notes,
        items=[i.model_dump() for i in body.items] if body.items else None,
        contact_email=ctx.user.email,
        by_buyer=True,  # the same rules as a buyer's request: delivered, inside the window
        company=b.name,
        requested_by="customer",
    )
    return _return_out(rr)


# ---------------------------------------------------------------- booking requests


def _booking_out(r: BookingRequest, shipment_number: str) -> PortalBookingOut:
    return PortalBookingOut(
        id=r.id,
        number=r.number,
        status=BookingStatus(r.status),
        customer_reference=r.customer_reference,
        pickup=BookingStopOut(**r.pickup),
        delivery=BookingStopOut(**r.delivery),
        pallets=r.pallets,
        weight_lb=r.weight_lb,
        commodity=r.commodity,
        notes=r.notes,
        shipment_id=r.shipment_id,
        shipment_number=shipment_number,
        decision_note=r.decision_note,
        created_at=r.created_at,
    )


async def _my_request(ctx: PortalCtx, request_id: uuid.UUID) -> BookingRequest:
    r = await ctx.session.scalar(
        select(BookingRequest).where(
            BookingRequest.tenant_id == ctx.tenant_id,
            BookingRequest.customer_id == ctx.customer_id,
            BookingRequest.id == request_id,
        )
    )
    if r is None:
        raise NotFound("Booking request not found")
    return r


@router.get("/booking-requests", response_model=PortalBookingPage)
async def portal_booking_requests(
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=100_000),
    ctx: PortalCtx = Depends(portal_ctx),
):
    q = select(BookingRequest).where(
        BookingRequest.tenant_id == ctx.tenant_id, BookingRequest.customer_id == ctx.customer_id
    )
    total = await ctx.session.scalar(select(func.count()).select_from(q.subquery()))
    rows = list(
        await ctx.session.scalars(
            q.order_by(BookingRequest.created_at.desc()).limit(limit).offset(offset)
        )
    )
    out = await requests_out(ctx.session, ctx.tenant_id, rows)
    numbers = {o.id: o.shipment_number for o in out}
    return PortalBookingPage(
        items=[_booking_out(r, numbers.get(r.id, "")) for r in rows], total=total or 0
    )


@router.post("/booking-requests", response_model=PortalBookingOut, status_code=201)
async def portal_request_booking(body: BookingRequestIn, ctx: PortalCtx = Depends(portal_ctx)):
    """Ask for a shipment to be booked. The team books it as asked, or says why not."""
    r = await bookings.create(
        ctx.session,
        ctx.tenant_id,
        ctx.customer_id,
        body,
        name=ctx.user.name or ctx.user.email,
        email=ctx.user.email,
    )
    return _booking_out(r, "")


@router.post("/booking-requests/{request_id}/cancel", response_model=PortalBookingOut)
async def portal_cancel_booking(request_id: uuid.UUID, ctx: PortalCtx = Depends(portal_ctx)):
    """Withdraw a request the team hasn't acted on yet."""
    r = await _my_request(ctx, request_id)
    await bookings.cancel(ctx.session, ctx.tenant_id, r)
    return _booking_out(r, "")


@router.get("/orders", response_model=PortalOrderPage)
async def portal_orders(
    status_: Literal["open", "shipped", "all"] = Query(default="all", alias="status"),
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=100_000),
    ctx: PortalCtx = Depends(portal_ctx),
):
    stmt = _orders_q(ctx)
    if status_ == "open":
        stmt = stmt.where(ChannelOrder.status == OrderStatus.OPEN)
    elif status_ == "shipped":
        stmt = stmt.where(ChannelOrder.status == OrderStatus.SHIPPED)
    if q and q.strip():
        like = f"%{q.strip().lower()}%"
        stmt = stmt.where(
            func.lower(ChannelOrder.number).like(like)
            | func.lower(ChannelOrder.ship_name).like(like)
        )
    total = await ctx.session.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = (
        await ctx.session.execute(
            stmt.order_by(ChannelOrder.placed_at.desc()).limit(limit).offset(offset)
        )
    ).all()
    sids = [o.shipment_id for o, _ in rows if o.shipment_id]
    ships = {}
    if sids:
        ships = {
            sid: (num, trk)
            for sid, num, trk in (
                await ctx.session.execute(
                    select(Shipment.id, Shipment.number, Shipment.tracking_number).where(
                        Shipment.tenant_id == ctx.tenant_id,
                        Shipment.customer_id == ctx.customer_id,
                        Shipment.id.in_(sids),
                    )
                )
            ).all()
        }
    items = []
    for o, store in rows:
        num, trk = ships.get(o.shipment_id, ("", "")) if o.shipment_id else ("", "")
        items.append(
            PortalOrderOut(
                id=o.id,
                number=o.number,
                store=store,
                placed_at=o.placed_at,
                ship_to=o.ship_name or o.ship_company,
                ship_city=o.ship_city,
                ship_region=o.ship_region,
                status=str(o.status),
                items=[
                    PortalOrderItem(
                        sku=str(i.get("sku") or ""),
                        title=str(i.get("title") or ""),
                        quantity=int(i.get("quantity") or 0),
                    )
                    for i in o.items or []
                ],
                shipment_id=o.shipment_id if num else None,
                shipment_number=num,
                tracking_number=trk,
            )
        )
    return PortalOrderPage(items=items, total=total or 0)


@router.get("/stock", response_model=list[PortalStockOut])
async def portal_stock(
    q: str | None = Query(default=None, max_length=100),
    low_stock: bool = False,
    ctx: PortalCtx = Depends(portal_ctx),
):
    return await _stock_rows(ctx, q, low_stock)


@router.get("/stock.csv", **file_route("text/csv"))
async def portal_stock_csv(
    q: str | None = Query(default=None, max_length=100),
    low_stock: bool = False,
    ctx: PortalCtx = Depends(portal_ctx),
):
    """Stock per product as a spreadsheet, with a row per warehouse that holds some."""
    rows = await _stock_rows(ctx, q, low_stock)
    out: list[list[object]] = []
    for r in rows:
        places = r.warehouses or [PortalStockWhere(warehouse="", on_hand=0)]
        for w in places:
            out.append(
                [
                    r.sku,
                    r.name,
                    r.barcode,
                    r.on_hand,
                    r.reserved,
                    r.available,
                    r.low_stock_at,
                    "yes" if r.low_stock else "",
                    w.warehouse,
                    w.on_hand,
                ]
            )
    return _csv(
        [
            "SKU",
            "Product",
            "Barcode",
            "On hand",
            "On open orders",
            "Available",
            "Low-stock level",
            "Running low",
            "Warehouse",
            "On hand in warehouse",
        ],
        out,
        "stock.csv",
    )


async def _stock_rows(ctx: PortalCtx, q: str | None, low_stock: bool) -> list[PortalStockOut]:
    stmt = select(Product).where(
        Product.tenant_id == ctx.tenant_id,
        Product.customer_id == ctx.customer_id,
        Product.is_active.is_(True),
    )
    if q and q.strip():
        like = f"%{q.strip().lower()}%"
        stmt = stmt.where(
            func.lower(Product.sku).like(like)
            | func.lower(Product.name).like(like)
            | (Product.barcode == q.strip())
        )
    products = list(await ctx.session.scalars(stmt.order_by(Product.sku)))
    levels = await wh.stock_for(ctx.session, ctx.tenant_id, products)
    bin_ids = {b for s in levels.values() for b in s.bins}
    where: dict[uuid.UUID, str] = {}
    if bin_ids:
        where = {
            bid: name
            for bid, name in (
                await ctx.session.execute(
                    select(Bin.id, Location.name)
                    .join(Warehouse, Warehouse.id == Bin.warehouse_id)
                    .join(Location, Location.id == Warehouse.location_id)
                    .where(Bin.id.in_(bin_ids))
                )
            ).all()
        }
    out = []
    for p in products:
        s = levels[p.id]
        if low_stock and not wh.low_stock(p, s):
            continue
        per: dict[str, int] = defaultdict(int)
        for bid, qty in s.bins.items():
            per[where.get(bid, "")] += qty
        out.append(
            PortalStockOut(
                sku=p.sku,
                name=p.name,
                barcode=p.barcode,
                on_hand=s.on_hand,
                reserved=s.reserved,
                available=s.available,
                low_stock_at=p.low_stock_at,
                low_stock=wh.low_stock(p, s),
                is_kit=p.is_kit,
                warehouses=[
                    PortalStockWhere(warehouse=w, on_hand=n) for w, n in sorted(per.items())
                ],
            )
        )
    return out


# ---------------------------------------------------------------- staff: portal access


def _user_out(u: PortalUser) -> PortalUserOut:
    return PortalUserOut(
        id=u.id,
        email=u.email,
        name=u.name,
        is_active=u.is_active,
        has_password=bool(u.password_hash),
        two_factor_enabled=u.two_factor_enabled,
        invited_by=u.invited_by,
        last_login_at=u.last_login_at,
        created_at=u.created_at,
    )


@staff_router.get("/{customer_id}/portal-users", response_model=list[PortalUserOut])
async def list_portal_users(
    customer_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """People at this customer who can sign in to the read-only customer portal."""
    await crm.get_customer(session, tenant.tenant_id, customer_id)
    return [_user_out(u) for u in await portal.list_users(control, tenant.tenant_id, customer_id)]


@staff_router.post(
    "/{customer_id}/portal-users",
    response_model=PortalUserOut,
    status_code=status.HTTP_201_CREATED,
)
async def invite_portal_user(
    customer_id: uuid.UUID,
    body: PortalInviteIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
    sender: EmailSender = Depends(get_email_sender),
):
    """Emails them a link to set a password. They then see this customer's shipments, store
    orders and stock, and nothing else. Inviting someone again sends a fresh link."""
    c = await crm.get_customer(session, tenant.tenant_id, customer_id)
    from app.core.outbox import current_actor

    u = await portal.invite(
        control,
        sender,
        tenant.tenant_id,
        customer_id=c.id,
        customer_name=c.name,
        email=str(body.email),
        name=body.name,
        invited_by=current_actor().name,
        brand=await workspace.brand(session, tenant.tenant_id, await _org_name(control, tenant)),
    )
    record_event(
        session,
        tenant.tenant_id,
        "portal_user.invited",
        str(u.id),
        {"email": u.email, "customer": c.name, "customer_id": str(c.id)},
    )
    await session.commit()
    return _user_out(u)


@staff_router.delete("/{customer_id}/portal-users/{portal_user_id}", response_model=PortalUserOut)
async def remove_portal_user(
    customer_id: uuid.UUID,
    portal_user_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Removes their access at once: signed out everywhere, links stop working. Invite them
    again to give it back."""
    c = await crm.get_customer(session, tenant.tenant_id, customer_id)
    u = await portal.get_user(control, tenant.tenant_id, portal_user_id)
    if u.customer_id != c.id:
        raise NotFound("Portal user not found")
    await portal.revoke(control, u)
    record_event(
        session,
        tenant.tenant_id,
        "portal_user.removed",
        str(u.id),
        {"email": u.email, "customer": c.name, "customer_id": str(c.id)},
    )
    await session.commit()
    return _user_out(u)


ROUTERS = [router, staff_router]
