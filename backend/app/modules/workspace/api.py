"""Company profile and locations, notification preferences, billing usage, and the audit log."""

import base64
import csv
import io
import uuid
from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel, EmailStr, Field, field_validator
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_control_session, utcnow
from app.core.email import EmailMessage, get_email_sender
from app.core.errors import DomainError, NotFound
from app.core.files import CSV, IMAGES, file_route
from app.core.outbox import OutboxEvent, record_event
from app.core.storage import get_storage
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.ai.models import AgentSuggestion, AISettings
from app.modules.fleet.models import Vehicle
from app.modules.identity.models import (
    ADMIN_ROLES,
    AuthEvent,
    Invitation,
    Membership,
    Organization,
    User,
)
from app.modules.shipments.models import Shipment
from app.modules.workspace import notify
from app.modules.workspace.models import Location, NotificationPreference
from app.modules.workspace.service import get_profile, logo_version

admin_only = require_role(ADMIN_ROLES)
company_router = APIRouter(prefix="/v1/company", tags=["company"])
notifications_router = APIRouter(prefix="/v1/notifications", tags=["notifications"])
billing_router = APIRouter(prefix="/v1/billing", tags=["billing"])
audit_router = APIRouter(prefix="/v1/audit", tags=["audit"])

HHMM = r"^([01]\d|2[0-3]):[0-5]\d$"
DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
LOGO_TYPES = {"image/png", "image/jpeg", "image/webp"}  # no SVG: it can carry scripts
LOGO_MAX = 2 * 1024 * 1024


# ---------------------------------------------------------------- company profile


def contrast_with_white(hex_color: str) -> float:
    """WCAG contrast ratio of white against `hex_color` ("#rrggbb")."""

    def channel(c: int) -> float:
        s = c / 255
        return s / 12.92 if s <= 0.03928 else ((s + 0.055) / 1.055) ** 2.4

    r, g, b = (int(hex_color[i : i + 2], 16) for i in (1, 3, 5))
    lum = 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
    return 1.05 / (lum + 0.05)


class ProfileFields(BaseModel):
    legal_name: str = Field(default="", max_length=200)
    tagline: str = Field(default="", max_length=200)
    founded_year: int | None = Field(default=None, ge=1800, le=2100)
    usdot_number: str = Field(default="", max_length=20, pattern=r"^\d{0,10}$")
    mc_number: str = Field(default="", max_length=20)
    headquarters: str = Field(default="", max_length=300)
    phone: str = Field(default="", max_length=40)
    website: str = Field(default="", max_length=200)
    time_zone: str = Field(default="America/Los_Angeles", max_length=60)
    distance_unit: Literal["mi", "km"] = "mi"
    weight_unit: Literal["lb", "kg"] = "lb"
    temperature_unit: Literal["F", "C"] = "F"
    currency: str = Field(default="USD", min_length=3, max_length=3)
    week_start: Literal["monday", "sunday"] = "monday"
    operating_days: list[Literal["mon", "tue", "wed", "thu", "fri", "sat", "sun"]] = Field(
        default_factory=lambda: ["mon", "tue", "wed", "thu", "fri", "sat"]
    )
    opens_at: str = Field(default="05:00", pattern=HHMM)
    closes_at: str = Field(default="21:00", pattern=HHMM)
    service_area: list[str] = Field(default_factory=list, max_length=60)
    sender_name: str = Field(default="", max_length=120)
    reply_to: EmailStr | Literal[""] = ""
    sms_number: str = Field(default="", max_length=40)
    include_tracking_link: bool = True
    brand_color: str = Field(
        default="",
        pattern=r"^(#[0-9A-Fa-f]{6})?$",
        description="#rrggbb for buttons and links on the customer portal and tracking page",
    )

    @field_validator("brand_color")
    @classmethod
    def _readable(cls, v: str) -> str:
        if v and contrast_with_white(v) < 3:
            raise ValueError("Pick a darker color: white text on it would be hard to read")
        return v.lower()

    @field_validator("time_zone")
    @classmethod
    def _tz(cls, v: str) -> str:
        from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

        try:
            ZoneInfo(v)
        except (ZoneInfoNotFoundError, ValueError, OSError) as exc:
            raise ValueError("Unknown time zone") from exc
        return v

    @field_validator("service_area")
    @classmethod
    def _areas(cls, v: list[str]) -> list[str]:
        out: list[str] = []
        for a in v:
            a = a.strip()[:80]
            if a and a.lower() not in {x.lower() for x in out}:
                out.append(a)
        return out

    @field_validator("currency")
    @classmethod
    def _currency(cls, v: str) -> str:
        return v.upper()


class LocationIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    kind: Literal["dc", "hub", "cross_dock", "yard", "office"] = "hub"
    line1: str = Field(default="", max_length=160)
    city: str = Field(default="", max_length=120)
    region: str = Field(default="", max_length=40)
    postal_code: str = Field(default="", max_length=20)
    country: str = Field(default="US", min_length=2, max_length=2)
    docks: int = Field(default=0, ge=0, le=1000)
    is_headquarters: bool = False
    notes: str = Field(default="", max_length=1000)


class LocationOut(LocationIn):
    id: uuid.UUID
    vehicles: int


class CompanyOut(ProfileFields):
    name: str
    slug: str
    created_at: datetime
    has_logo: bool
    logo_version: str
    locations: list[LocationOut]
    vehicles_total: int


class LogoIn(BaseModel):
    filename: str = Field(max_length=200)
    content_type: str
    data_base64: str


async def _locations(session: AsyncSession, t: uuid.UUID) -> tuple[list[LocationOut], int]:
    rows = list(
        await session.scalars(
            select(Location)
            .where(Location.tenant_id == t, Location.is_active.is_(True))
            .order_by(Location.is_headquarters.desc(), Location.created_at)
        )
    )
    bases = list(
        await session.scalars(
            select(Vehicle.home_base).where(Vehicle.tenant_id == t, Vehicle.is_active.is_(True))
        )
    )

    def count(loc: Location) -> int:
        keys = {k.lower() for k in (loc.name, loc.city) if k}
        return sum(1 for b in bases if b and any(k in b.lower() or b.lower() in k for k in keys))

    return (
        [
            LocationOut(
                id=r.id, vehicles=count(r), **{f: getattr(r, f) for f in LocationIn.model_fields}
            )
            for r in rows
        ],
        len(bases),
    )


async def _company(session: AsyncSession, control: AsyncSession, t: uuid.UUID) -> CompanyOut:
    org = await control.get(Organization, t)
    p = await get_profile(session, t)
    locs, total = await _locations(session, t)
    await session.commit()
    return CompanyOut(
        name=org.name if org else "",
        slug=org.slug if org else "",
        created_at=org.created_at if org else utcnow(),
        has_logo=bool(p.logo_key),
        logo_version=logo_version(p),
        locations=locs,
        vehicles_total=total,
        **{f: getattr(p, f) for f in ProfileFields.model_fields},
    )


@company_router.get("", response_model=CompanyOut)
async def get_company(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    return await _company(session, control, tenant.tenant_id)


@company_router.put("", response_model=CompanyOut)
async def put_company(
    body: ProfileFields,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    p = await get_profile(session, tenant.tenant_id)
    changed = sorted(f for f, v in body.model_dump().items() if getattr(p, f) != v)
    for f, v in body.model_dump().items():
        setattr(p, f, v)
    if changed:
        record_event(session, tenant.tenant_id, "company.updated", str(p.id), {"fields": changed})
    await session.commit()
    return await _company(session, control, tenant.tenant_id)


@company_router.put("/logo", response_model=CompanyOut)
async def upload_logo(
    body: LogoIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    if body.content_type not in LOGO_TYPES:
        raise DomainError("Upload a PNG, JPEG or WebP image")
    try:
        data = base64.b64decode(body.data_base64, validate=True)
    except ValueError as exc:
        raise DomainError("The file couldn't be read") from exc
    if len(data) > LOGO_MAX:
        raise DomainError("The logo must be 2 MB or smaller")
    p = await get_profile(session, tenant.tenant_id)
    key = f"{tenant.tenant_id}/branding/{uuid.uuid4().hex}"
    await get_storage().put(key, data, body.content_type)
    p.logo_key, p.logo_type = key, body.content_type
    record_event(session, tenant.tenant_id, "company.logo_changed", str(p.id), {})
    await session.commit()
    return await _company(session, control, tenant.tenant_id)


@company_router.delete("/logo", response_model=CompanyOut)
async def delete_logo(
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    p = await get_profile(session, tenant.tenant_id)
    p.logo_key, p.logo_type = "", ""
    record_event(session, tenant.tenant_id, "company.logo_removed", str(p.id), {})
    await session.commit()
    return await _company(session, control, tenant.tenant_id)


@company_router.get("/logo", **file_route(*IMAGES))
async def get_logo(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    p = await get_profile(session, tenant.tenant_id)
    await session.commit()
    if not p.logo_key:
        raise NotFound("No logo")
    data = await get_storage().get(p.logo_key)
    return Response(
        data,
        media_type=p.logo_type,
        headers={"Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff"},
    )


async def _get_location(session: AsyncSession, t: uuid.UUID, lid: uuid.UUID) -> Location:
    loc = await session.scalar(select(Location).where(Location.tenant_id == t, Location.id == lid))
    if loc is None or not loc.is_active:
        raise NotFound("Location not found")
    return loc


async def _only_one_hq(session: AsyncSession, t: uuid.UUID, keep: Location) -> None:
    if keep.is_headquarters:
        for other in await session.scalars(
            select(Location).where(
                Location.tenant_id == t, Location.id != keep.id, Location.is_headquarters.is_(True)
            )
        ):
            other.is_headquarters = False


@company_router.post("/locations", response_model=CompanyOut, status_code=201)
async def add_location(
    body: LocationIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    loc = Location(tenant_id=tenant.tenant_id, **body.model_dump())
    session.add(loc)
    await session.flush()
    await _only_one_hq(session, tenant.tenant_id, loc)
    record_event(session, tenant.tenant_id, "location.created", str(loc.id), {"name": loc.name})
    await session.commit()
    return await _company(session, control, tenant.tenant_id)


@company_router.put("/locations/{location_id}", response_model=CompanyOut)
async def update_location(
    location_id: uuid.UUID,
    body: LocationIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    loc = await _get_location(session, tenant.tenant_id, location_id)
    for f, v in body.model_dump().items():
        setattr(loc, f, v)
    await _only_one_hq(session, tenant.tenant_id, loc)
    record_event(session, tenant.tenant_id, "location.updated", str(loc.id), {"name": loc.name})
    await session.commit()
    return await _company(session, control, tenant.tenant_id)


@company_router.delete("/locations/{location_id}", response_model=CompanyOut)
async def remove_location(
    location_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    loc = await _get_location(session, tenant.tenant_id, location_id)
    loc.is_active = False
    loc.is_headquarters = False
    record_event(session, tenant.tenant_id, "location.removed", str(loc.id), {"name": loc.name})
    await session.commit()
    return await _company(session, control, tenant.tenant_id)


# ---------------------------------------------------------------- notifications


class ChannelSet(BaseModel):
    in_app: bool = False
    email: bool = False
    sms: bool = False
    push: bool = False


class NotificationEventOut(BaseModel):
    id: str
    group: str
    label: str
    description: str
    routine: bool
    in_app_available: bool
    in_app_locked: bool


class NotificationPrefsOut(BaseModel):
    events: list[NotificationEventOut]
    channels: dict[str, ChannelSet]
    live_channels: list[str]
    quiet_hours: bool
    quiet_start: str
    quiet_end: str
    digest: bool
    queued: int
    last_digest_at: datetime | None
    time_zone: str
    email: str


class NotificationPrefsIn(BaseModel):
    channels: dict[str, ChannelSet] = Field(default_factory=dict)
    quiet_hours: bool = False
    quiet_start: str = Field(default="22:00", pattern=HHMM)
    quiet_end: str = Field(default="06:00", pattern=HHMM)
    digest: bool = False


async def _my_pref(session: AsyncSession, t: uuid.UUID, user_id: uuid.UUID):
    return await session.scalar(
        select(NotificationPreference).where(
            NotificationPreference.tenant_id == t, NotificationPreference.user_id == user_id
        )
    )


async def _prefs_out(
    session: AsyncSession, control: AsyncSession, tenant: TenantContext
) -> NotificationPrefsOut:
    pref = await _my_pref(session, tenant.tenant_id, tenant.user_id)
    profile = await get_profile(session, tenant.tenant_id)
    user = await control.get(User, tenant.user_id)
    await session.commit()
    return NotificationPrefsOut(
        events=[
            NotificationEventOut(
                id=e["id"],
                group=e["group"],
                label=e["label"],
                description=e["description"],
                routine=e["routine"],
                in_app_available=e["in_app"],
                in_app_locked=bool(e.get("in_app_locked")),
            )
            for e in notify.EVENTS
        ],
        channels={k: ChannelSet(**v) for k, v in notify.effective(pref, tenant.role).items()},
        live_channels=sorted(notify.LIVE_CHANNELS),
        quiet_hours=pref.quiet_hours if pref else False,
        quiet_start=pref.quiet_start if pref else "22:00",
        quiet_end=pref.quiet_end if pref else "06:00",
        digest=pref.digest if pref else False,
        queued=len(pref.digest_queue) if pref else 0,
        last_digest_at=pref.last_digest_at if pref else None,
        time_zone=profile.time_zone,
        email=user.email if user else "",
    )


@notifications_router.get("/preferences", response_model=NotificationPrefsOut)
async def get_preferences(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Your own choices (each person sets theirs; defaults follow your role)."""
    return await _prefs_out(session, control, tenant)


@notifications_router.put("/preferences", response_model=NotificationPrefsOut)
async def put_preferences(
    body: NotificationPrefsIn,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    pref = await _my_pref(session, tenant.tenant_id, tenant.user_id)
    if pref is None:
        pref = NotificationPreference(
            tenant_id=tenant.tenant_id, user_id=tenant.user_id, channels={}, digest_queue=[]
        )
        session.add(pref)
    pref.channels = {
        k: {"in_app": v.in_app, "email": v.email}
        for k, v in body.channels.items()
        if k in notify.EVENT_IDS
    }
    pref.quiet_hours, pref.quiet_start, pref.quiet_end = (
        body.quiet_hours,
        body.quiet_start,
        body.quiet_end,
    )
    pref.digest = body.digest
    await session.commit()
    return await _prefs_out(session, control, tenant)


@notifications_router.post("/preferences/reset", response_model=NotificationPrefsOut)
async def reset_preferences(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    pref = await _my_pref(session, tenant.tenant_id, tenant.user_id)
    if pref is not None:
        pref.channels = {}
        await session.commit()
    return await _prefs_out(session, control, tenant)


@notifications_router.post("/test", status_code=status.HTTP_204_NO_CONTENT)
async def send_test(
    tenant: TenantContext = Depends(get_tenant),
    control: AsyncSession = Depends(get_control_session),
) -> Response:
    user = await control.get(User, tenant.user_id)
    if user is None:
        raise NotFound("User not found")
    await get_email_sender().send(
        EmailMessage(
            to=user.email,
            subject="Test notification from Lanewise",
            text=f"Hi {user.name.split(' ')[0]},\n\nNotifications reach this address. You can "
            "change what you're told about in Settings → Notifications.",
            link=notify._link("/settings/notifications"),
            action_label="Notification settings",
        )
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------- billing


class BillingDetails(BaseModel):
    billing_contact: str = Field(default="", max_length=160)
    invoice_email: EmailStr | Literal[""] = ""
    purchase_order: str = Field(default="", max_length=60)
    billing_address: str = Field(default="", max_length=300)
    tax_id: str = Field(default="", max_length=40)


class UsageLine(BaseModel):
    key: str
    label: str
    used: int
    note: str


class BillingOut(BaseModel):
    plan: str
    plan_note: str
    period_start: datetime
    period_end: datetime
    usage: list[UsageLine]
    history: list[dict]
    details: BillingDetails


def _month_start(d: datetime, back: int = 0) -> datetime:
    y, m = d.year, d.month - back
    while m <= 0:
        y, m = y - 1, m + 12
    return d.replace(year=y, month=m, day=1, hour=0, minute=0, second=0, microsecond=0)


async def _count_events(session: AsyncSession, t: uuid.UUID, topic: str, start, end) -> int:
    return (
        await session.scalar(
            select(func.count())
            .select_from(OutboxEvent)
            .where(
                OutboxEvent.tenant_id == t,
                OutboxEvent.topic == topic,
                OutboxEvent.created_at >= start,
                OutboxEvent.created_at < end,
            )
        )
        or 0
    )


@billing_router.get("", response_model=BillingOut)
async def billing(
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    t = tenant.tenant_id
    now = utcnow()
    start, end = _month_start(now), _month_start(now.replace(day=28) + timedelta(days=5))
    vehicles = await session.scalar(
        select(func.count())
        .select_from(Vehicle)
        .where(Vehicle.tenant_id == t, Vehicle.is_active.is_(True))
    )
    seats = await control.scalar(
        select(func.count()).select_from(Membership).where(Membership.tenant_id == t)
    )
    pending = await control.scalar(
        select(func.count())
        .select_from(Invitation)
        .where(
            Invitation.tenant_id == t, Invitation.accepted_at.is_(None), Invitation.expires_at > now
        )
    )
    ai_row = await session.scalar(select(AISettings).where(AISettings.tenant_id == t))
    llm_calls = ai_row.llm_calls if ai_row and ai_row.usage_month == now.strftime("%Y-%m") else 0

    async def month(start_, end_) -> dict:
        suggestions = await session.scalar(
            select(func.count())
            .select_from(AgentSuggestion)
            .where(
                AgentSuggestion.tenant_id == t,
                AgentSuggestion.created_at >= start_,
                AgentSuggestion.created_at < end_,
            )
        )
        shipments = await session.scalar(
            select(func.count())
            .select_from(Shipment)
            .where(
                Shipment.tenant_id == t, Shipment.created_at >= start_, Shipment.created_at < end_
            )
        )
        return {
            "month": start_.strftime("%Y-%m"),
            "shipments": shipments or 0,
            "labels": await _count_events(session, t, "label.purchased", start_, end_),
            "ai_suggestions": suggestions or 0,
            "customer_emails": await _count_events(session, t, "customer.emailed", start_, end_),
        }

    this = await month(start, end)
    history = [this]
    for back in range(1, 6):
        history.append(await month(_month_start(now, back), _month_start(now, back - 1)))
    p = await get_profile(session, t)
    await session.commit()
    return BillingOut(
        plan="",
        plan_note="Labels take a Lanewise fee from prepaid credit; postage is billed by your "
        "carriers. Usage below is counted from your own data.",
        period_start=start,
        period_end=end,
        usage=[
            UsageLine(key="vehicles", label="Vehicles", used=vehicles or 0, note="active"),
            UsageLine(
                key="seats",
                label="Seats",
                used=seats or 0,
                note=f"{pending} invite{'s' if pending != 1 else ''} pending"
                if pending
                else "members",
            ),
            UsageLine(
                key="shipments",
                label="Shipments",
                used=this["shipments"],
                note="created this month",
            ),
            UsageLine(key="labels", label="Labels", used=this["labels"], note="bought this month"),
            UsageLine(
                key="ai",
                label="AI actions",
                used=this["ai_suggestions"],
                note=f"suggestions this month · {llm_calls} LLM calls",
            ),
            UsageLine(
                key="emails",
                label="Customer emails",
                used=this["customer_emails"],
                note="sent this month",
            ),
        ],
        history=history,
        details=BillingDetails(**{f: getattr(p, f) for f in BillingDetails.model_fields}),
    )


@billing_router.put("/details", response_model=BillingDetails)
async def put_billing_details(
    body: BillingDetails,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    p = await get_profile(session, tenant.tenant_id)
    for f, v in body.model_dump().items():
        setattr(p, f, v)
    record_event(session, tenant.tenant_id, "billing_details.updated", str(p.id), {})
    await session.commit()
    return body


# ---------------------------------------------------------------- audit log

# topic -> (category, action text). The target comes from the payload.
AUDIT: dict[str, tuple[str, str]] = {
    "shipment.created": ("shipments", "Created a shipment"),
    "shipment.status_changed": ("shipments", "Changed a shipment's status"),
    "shipment.rebooked": ("shipments", "Rebooked a failed delivery"),
    "shipment.assigned": ("dispatch", "Assigned a load"),
    "label.purchased": ("shipments", "Bought a label"),
    "label.voided": ("shipments", "Voided a label"),
    "customs.declared": ("shipments", "Filed a customs declaration"),
    "route_plan.created": ("dispatch", "Created a route plan"),
    "route_plan.updated": ("dispatch", "Changed a route plan"),
    "route_plan.optimized": ("dispatch", "Optimized a route plan"),
    "route_plan.stops_changed": ("dispatch", "Changed a route's stops"),
    "route_plan.deleted": ("dispatch", "Deleted a route plan"),
    "driver.created": ("fleet", "Added a driver"),
    "driver.updated": ("fleet", "Updated a driver"),
    "driver.removed": ("fleet", "Removed a driver"),
    "vehicle.created": ("fleet", "Added a vehicle"),
    "vehicle.updated": ("fleet", "Updated a vehicle"),
    "vehicle.removed": ("fleet", "Removed a vehicle"),
    "vehicle.photo_changed": ("fleet", "Changed a vehicle photo"),
    "vehicle.photo_removed": ("fleet", "Removed a vehicle photo"),
    "driver.photo_changed": ("fleet", "Changed a driver photo"),
    "driver.photo_removed": ("fleet", "Removed a driver photo"),
    "api_key.created": ("settings", "Created an API key"),
    "api_key.revoked": ("settings", "Revoked an API key"),
    "api_key.version_changed": ("settings", "Changed an API key's API version"),
    "report.scheduled": ("settings", "Scheduled a report"),
    "report.schedule_changed": ("settings", "Changed a scheduled report"),
    "report.unscheduled": ("settings", "Removed a scheduled report"),
    "shipping_rule.created": ("settings", "Added a shipping rule"),
    "shipping_rule.updated": ("settings", "Changed a shipping rule"),
    "shipping_rule.deleted": ("settings", "Removed a shipping rule"),
    "shipping_rule.reordered": ("settings", "Reordered shipping rules"),
    "telematics.connected": ("settings", "Connected a GPS / ELD provider"),
    "telematics.disconnected": ("settings", "Disconnected a GPS / ELD provider"),
    "webhook.created": ("settings", "Added a webhook endpoint"),
    "webhook.updated": ("settings", "Changed a webhook endpoint"),
    "webhook.deleted": ("settings", "Removed a webhook endpoint"),
    "webhook.secret_rotated": ("settings", "Rotated a webhook secret"),
    "customer.created": ("customers", "Added a customer"),
    "customer.emailed": ("customers", "Emailed a customer"),
    "conversation.created": ("customers", "Started a conversation"),
    "conversation.archived": ("customers", "Archived a conversation"),
    "conversation.unarchived": ("customers", "Reopened a conversation"),
    "message.sent": ("customers", "Sent a message"),
    "message.noted": ("customers", "Added an internal note"),
    "template.saved": ("customers", "Saved a message template"),
    "template.deleted": ("customers", "Deleted a message template"),
    "return.requested": ("customers", "Requested a return"),
    "return.approved": ("customers", "Approved a return"),
    "return.rejected": ("customers", "Rejected a return"),
    "return.received": ("customers", "Received a return"),
    "document.uploaded": ("documents", "Uploaded a document"),
    "document.updated": ("documents", "Reviewed a document"),
    "document.deleted": ("documents", "Deleted a document"),
    "agent_suggestion.created": ("ai", "Made a suggestion"),
    "agent_suggestion.approved": ("ai", "Approved an agent suggestion"),
    "agent_suggestion.dismissed": ("ai", "Dismissed an agent suggestion"),
    "ai_settings.updated": ("settings", "Changed AI settings"),
    "ai_policy.updated": ("settings", "Changed the AI autonomy policy"),
    "agent_settings.updated": ("ai", "Changed an agent's levels and guardrails"),
    "agents.paused": ("ai", "Paused all agents"),
    "agents.resumed": ("ai", "Resumed all agents"),
    "agent_activity.exported": ("ai", "Exported the agent activity log"),
    "carrier_account.connected": ("integrations", "Connected a carrier account"),
    "carrier_account.disconnected": ("integrations", "Disconnected a carrier account"),
    "shopify_store.connected": ("integrations", "Connected a Shopify store"),
    "shopify_store.disconnected": ("integrations", "Disconnected a Shopify store"),
    "sales_channel.connected": ("integrations", "Connected a store"),
    "sales_channel.disconnected": ("integrations", "Disconnected a store"),
    "warehouse.created": ("warehouse", "Set up a warehouse"),
    "stock.received": ("warehouse", "Received stock"),
    "pick_list.created": ("warehouse", "Made a pick list"),
    "pick_list.picked": ("warehouse", "Picked an order"),
    "pick_list.packed": ("warehouse", "Packed an order"),
    "pick_list.cancelled": ("warehouse", "Cancelled a pick list"),
    "cycle_count.started": ("warehouse", "Started a cycle count"),
    "cycle_count.completed": ("warehouse", "Completed a cycle count"),
    "products.imported": ("warehouse", "Imported products from a file"),
    "products.exported": ("warehouse", "Exported products"),
    "products.import_undone": ("warehouse", "Undid a product import"),
    "order.stock_taken": ("warehouse", "Took an order's stock when its label was bought"),
    "order.stock_short": ("warehouse", "Shipped an order with stock missing from the shelves"),
    "order.stock_returned": ("warehouse", "Put stock back after a label was voided"),
    "predictions.trained": ("ai", "Trained the delivery-time models"),
    "device.added": ("fleet", "Added a sensor"),
    "portal_user.invited": ("customers", "Gave a customer portal access"),
    "booking.requested": ("shipments", "Asked for a shipment from the customer portal"),
    "booking.booked": ("shipments", "Booked a customer's shipment request"),
    "booking.declined": ("shipments", "Declined a customer's shipment request"),
    "booking.cancelled": ("shipments", "Withdrew a shipment request"),
    "portal_user.removed": ("customers", "Removed a customer's portal access"),
    "shipment.temperature_excursion": ("shipments", "A sensor read out of range"),
    "shipment.temperature_range_changed": ("shipments", "Changed a temperature range"),
    "device.offline": ("shipments", "A sensor stopped reporting"),
    "device.online": ("shipments", "A sensor is reporting again"),
    "device.low_battery": ("shipments", "A sensor's battery is low"),
    "device.alert_settings_changed": ("settings", "Changed when sensors raise alerts"),
    "orders.imported": ("integrations", "Imported store orders"),
    "order.fulfilled": ("integrations", "Sent tracking to a store"),
    "company.updated": ("settings", "Changed company details"),
    "company.logo_changed": ("settings", "Changed the logo"),
    "company.logo_removed": ("settings", "Removed the logo"),
    "location.created": ("settings", "Added a location"),
    "location.updated": ("settings", "Changed a location"),
    "location.removed": ("settings", "Removed a location"),
    "billing_details.updated": ("settings", "Changed billing details"),
    "billing.credit_added": ("settings", "Added Lanewise credit"),
    "billing.alert_changed": ("settings", "Changed the low-credit alert"),
    "billing.low_credit": ("settings", "Lanewise credit fell below the alert"),
    "audit.exported": ("settings", "Exported the audit log"),
}
AUTH: dict[str, str] = {
    "login": "Signed in",
    "login_failed": "Failed to sign in",
    "signup": "Created the workspace",
    "member_invited": "Invited a member",
    "member_removed": "Removed a member",
    "role_changed": "Changed a role",
    "password_reset": "Reset their password",
    "password_reset_requested": "Asked for a password reset",
    "two_factor_enabled": "Turned on two-factor",
    "two_factor_disabled": "Turned off two-factor",
    "two_factor_failed": "Entered a wrong two-factor code",
    "two_factor_policy_changed": "Changed the two-factor policy",
    "portal_two_factor_policy_changed": "Changed the customer portal two-step policy",
    "sessions_revoked": "Signed out devices",
}
Category = Literal[
    "shipments",
    "dispatch",
    "fleet",
    "warehouse",
    "customers",
    "documents",
    "ai",
    "integrations",
    "settings",
    "security",
]
ActorKind = Literal["person", "agent", "customer", "system", "api_key"]


class AuditItem(BaseModel):
    id: str
    at: datetime
    actor_kind: str
    actor_name: str
    action: str
    target: str
    category: str
    source: str
    detail: str


class AuditOut(BaseModel):
    items: list[AuditItem]
    total: int
    today: int
    today_by_agents: int
    today_by_people: int
    month: int


def _target(topic: str, p: dict) -> str:
    if topic.startswith("agent_suggestion"):
        return " · ".join(x for x in (p.get("ref"), p.get("title")) if x)[:160]
    for k in ("number", "code", "name", "shop", "carrier", "filename", "title"):
        if p.get(k):
            return str(p[k])[:160]
    if topic == "orders.imported":
        return f"{p.get('count', 0)} orders"
    if p.get("fields"):
        return ", ".join(str(f).replace("_", " ") for f in p["fields"])[:160]
    return ""


def _audit_item(e: OutboxEvent) -> AuditItem:
    category, action = AUDIT.get(e.topic, ("other", e.topic.replace(".", " ").replace("_", " ")))
    p = e.payload or {}
    if e.topic == "shipment.status_changed":
        action = f"Changed a shipment to {str(p.get('to', '')).replace('_', ' ')}"
    detail = ""
    if e.topic == "agent_suggestion.created":
        action = "Requested approval" if p.get("needs_approval") else "Posted an update"
    if e.topic == "agent_suggestion.approved" and p.get("automatic"):
        action = "Carried out a suggestion on its own (autonomous)"
    if e.topic == "agent_suggestion.dismissed" and p.get("reason"):
        detail = str(p["reason"])[:300]
    return AuditItem(
        id=str(e.id),
        at=e.created_at,
        actor_kind=e.actor_kind or "system",
        actor_name=e.actor_name or "Lanewise",
        action=action,
        target=_target(e.topic, p),
        category=category,
        source=e.source,
        detail=detail,
    )


def _since(days: int) -> datetime | None:
    if days <= 0:
        return None
    now = utcnow()
    if days == 1:
        return now.replace(hour=0, minute=0, second=0, microsecond=0)
    return now - timedelta(days=days)


async def _audit(
    session: AsyncSession,
    control: AsyncSession,
    t: uuid.UUID,
    *,
    days: int,
    actor: ActorKind | None,
    category: Category | None,
    q: str,
    limit: int,
    offset: int,
) -> tuple[list[AuditItem], int]:
    since = _since(days)
    want = offset + limit
    items: list[AuditItem] = []
    total = 0
    if category != "security":
        stmt = select(OutboxEvent).where(OutboxEvent.tenant_id == t)
        if since:
            stmt = stmt.where(OutboxEvent.created_at >= since)
        if actor:
            stmt = stmt.where(OutboxEvent.actor_kind == actor)
        if category:
            stmt = stmt.where(
                OutboxEvent.topic.in_([k for k, v in AUDIT.items() if v[0] == category])
            )
        if q:
            like = f"%{q}%"
            stmt = stmt.where(
                or_(OutboxEvent.actor_name.ilike(like), OutboxEvent.topic.ilike(like))
            )
        total += await session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
        rows = await session.scalars(stmt.order_by(OutboxEvent.created_at.desc()).limit(want))
        items += [_audit_item(e) for e in rows]
    if category in (None, "security") and actor in (None, "person"):
        stmt = select(AuthEvent).where(AuthEvent.tenant_id == t, AuthEvent.kind.in_(list(AUTH)))
        if since:
            stmt = stmt.where(AuthEvent.created_at >= since)
        total += await control.scalar(select(func.count()).select_from(stmt.subquery())) or 0
        auth = list(await control.scalars(stmt.order_by(AuthEvent.created_at.desc()).limit(want)))
        ids = {a.actor_id or a.user_id for a in auth} - {None}
        names = (
            dict((await control.execute(select(User.id, User.name).where(User.id.in_(ids)))).all())
            if ids
            else {}
        )
        for a in auth:
            who = names.get(a.actor_id or a.user_id, "Someone")
            target = names.get(a.user_id, "") if a.actor_id and a.user_id != a.actor_id else ""
            item = AuditItem(
                id=str(a.id),
                at=a.created_at,
                actor_kind="person",
                actor_name=who,
                action=AUTH[a.kind],
                target=target or a.detail.get("role", "") or a.detail.get("email", ""),
                category="security",
                source=a.ip,
                detail="",
            )
            if not q or q.lower() in (item.actor_name + item.action + item.target).lower():
                items.append(item)
    items.sort(key=lambda i: i.at, reverse=True)
    return items[offset : offset + limit], total


@audit_router.get("", response_model=AuditOut)
async def audit_log(
    days: int = Query(default=7, ge=0, le=730, description="1 = today, 0 = everything"),
    actor: ActorKind | None = None,
    category: Category | None = None,
    q: str = Query(default="", max_length=80),
    limit: int = Query(default=25, ge=1, le=200),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Everything people, agents, customers and the system changed. Read-only."""
    t = tenant.tenant_id
    items, total = await _audit(
        session,
        control,
        t,
        days=days,
        actor=actor,
        category=category,
        q=q.strip(),
        limit=limit,
        offset=offset,
    )
    today = _since(1)
    by_kind = dict(
        (
            await session.execute(
                select(OutboxEvent.actor_kind, func.count())
                .where(OutboxEvent.tenant_id == t, OutboxEvent.created_at >= today)
                .group_by(OutboxEvent.actor_kind)
            )
        ).all()
    )
    logins_today = (
        await control.scalar(
            select(func.count())
            .select_from(AuthEvent)
            .where(
                AuthEvent.tenant_id == t,
                AuthEvent.created_at >= today,
                AuthEvent.kind.in_(list(AUTH)),
            )
        )
        or 0
    )
    month = (
        await session.scalar(
            select(func.count())
            .select_from(OutboxEvent)
            .where(OutboxEvent.tenant_id == t, OutboxEvent.created_at >= _month_start(utcnow()))
        )
        or 0
    )
    return AuditOut(
        items=items,
        total=total,
        today=sum(by_kind.values()) + logins_today,
        today_by_agents=by_kind.get("agent", 0),
        today_by_people=by_kind.get("person", 0) + logins_today,
        month=month,
    )


@audit_router.get("/export", **file_route(CSV))
async def audit_export(
    days: int = Query(default=30, ge=0, le=730),
    actor: ActorKind | None = None,
    category: Category | None = None,
    q: str = Query(default="", max_length=80),
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    items, _ = await _audit(
        session,
        control,
        tenant.tenant_id,
        days=days,
        actor=actor,
        category=category,
        q=q.strip(),
        limit=10_000,
        offset=0,
    )
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["time_utc", "actor_type", "actor", "action", "target", "category", "source"])
    for i in items:
        w.writerow(
            [i.at.isoformat(), i.actor_kind, i.actor_name, i.action, i.target, i.category, i.source]
        )
    record_event(session, tenant.tenant_id, "audit.exported", "audit", {"rows": len(items)})
    await session.commit()
    return Response(
        buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="lanewise-audit-log.csv"'},
    )
