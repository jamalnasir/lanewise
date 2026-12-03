"""The public ETA page for one shipment: /v1/public/track/{token}, no sign-in.

Anyone with the share link (see `share.py`) sees the sender's name, the shipment number, status,
ETA, delivery window, origin and destination cities, an estimated progress and the last few
tracking events. Never prices, contacts, phone numbers, addresses or the customer's name.
"""

from datetime import datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_control_session, open_tenant_session, utcnow
from app.core.errors import NotFound
from app.core.files import IMAGES, file_route
from app.core.ratelimit import RateLimiter, client_ip
from app.modules.feedback.api import FeedbackOut, feedback_state
from app.modules.identity.models import Organization
from app.modules.identity.provisioning import WorkspaceUnavailable, tenant_db_for
from app.modules.iot.service import SENSOR_EVENT
from app.modules.shipments.models import Shipment, ShipmentStatus
from app.modules.tracking.share import read_share_token
from app.modules.workspace.service import brand, logo_response

router = APIRouter(prefix="/v1/public/track", tags=["tracking (public)"])

# Like the return portal: per caller address, and per link (a page left open refreshes).
public_ip_limiter = RateLimiter("track-ip", limit=120, window_seconds=60 * 60)
public_token_limiter = RateLimiter("track-token", limit=60, window_seconds=10 * 60)

NOT_FOUND = "This tracking link isn't valid"
EVENTS_SHOWN = 5
MOVING = (ShipmentStatus.PICKED_UP, ShipmentStatus.IN_TRANSIT, ShipmentStatus.OUT_FOR_DELIVERY)
# Events are described by their status only: staff notes and assignment events can name people.
EVENT_LABELS = {
    ShipmentStatus.DRAFT: "Shipment created",
    ShipmentStatus.BOOKED: "Shipment booked",
    ShipmentStatus.ASSIGNED: "Scheduled for pickup",
    ShipmentStatus.PICKED_UP: "Picked up",
    ShipmentStatus.IN_TRANSIT: "In transit",
    ShipmentStatus.OUT_FOR_DELIVERY: "Out for delivery",
    ShipmentStatus.DELIVERED: "Delivered",
    ShipmentStatus.FAILED: "Delivery exception",
    ShipmentStatus.CANCELLED: "Cancelled",
}


class PublicTrackingEvent(BaseModel):
    description: str
    city: str
    occurred_at: datetime


class PublicTemperature(BaseModel):
    """Cold chain, for the receiver: the range and whether sensors kept it."""

    min_c: Decimal | None
    max_c: Decimal | None
    readings: int
    kept_in_range: bool = Field(description="No sensor reading went outside the range")
    minutes_out_of_range: int


class PublicTrackingOut(BaseModel):
    company: str = Field(description="The sender's name, as on its customer emails")
    number: str
    status: ShipmentStatus
    eta: datetime | None
    delivery_window_start: datetime
    delivery_window_end: datetime
    origin_city: str
    origin_region: str
    destination_city: str
    destination_region: str
    progress: float = Field(
        ge=0, le=1, description="Estimated from pickup time and ETA (not GPS): 0 to 1"
    )
    events: list[PublicTrackingEvent] = Field(description="Newest first")
    can_rate: bool = Field(default=False, description="Delivered recently: feedback is open")
    feedback: FeedbackOut | None = None
    brand_color: str = Field(default="", description="#rrggbb, or empty for the default")
    logo_version: str = Field(default="", description="Empty when the company has no logo")
    temperature: PublicTemperature | None = Field(
        default=None, description="Only for shipments with a temperature range and sensor readings"
    )


def estimated_progress(s: Shipment, now: datetime) -> float:
    """Share of the time from pickup to ETA that has passed, as on the tracking page."""
    if s.status == ShipmentStatus.DELIVERED:
        return 1.0
    if s.status not in MOVING:
        return 0.0
    start, end = s.pickup_window_start, s.eta or s.delivery_window_end
    span = (end - start).total_seconds()
    if span <= 0:
        return 0.5
    return round(min(0.97, max(0.03, (now - start).total_seconds() / span)), 3)


@router.get("/{token}", response_model=PublicTrackingOut)
async def public_tracking(
    token: str, request: Request, control: AsyncSession = Depends(get_control_session)
):
    """No sign-in: the shipment named by a signed share link. Any bad link is a 404."""
    await public_ip_limiter.hit(client_ip(request))
    ids = read_share_token(token)
    if ids is None:
        raise NotFound(NOT_FOUND)
    tenant_id, shipment_id = ids
    await public_token_limiter.hit(token)
    try:
        db_name = await tenant_db_for(control, tenant_id)
    except WorkspaceUnavailable as exc:
        raise NotFound(NOT_FOUND) from exc
    org = await control.get(Organization, tenant_id)
    async with open_tenant_session(db_name) as session:
        s = await session.scalar(
            select(Shipment).where(Shipment.tenant_id == tenant_id, Shipment.id == shipment_id)
        )
        if s is None or s.status in (ShipmentStatus.DRAFT, ShipmentStatus.CANCELLED):
            raise NotFound(NOT_FOUND)
        b = await brand(session, tenant_id, org.name if org else "")
        sender = b.name
        can_rate, feedback = await feedback_state(session, s)
        temperature = None
        if s.temp_min_c is not None or s.temp_max_c is not None:
            from app.modules.iot import service as iot

            summary, _ = await iot.summary(session, s)
            if summary.readings:
                temperature = PublicTemperature(
                    min_c=s.temp_min_c,
                    max_c=s.temp_max_c,
                    readings=summary.readings,
                    kept_in_range=not summary.excursions,
                    minutes_out_of_range=summary.minutes_out,
                )
        return PublicTrackingOut(
            brand_color=b.color,
            logo_version=b.logo_version,
            temperature=temperature,
            can_rate=can_rate,
            feedback=feedback,
            company=sender or "Your shipper",
            number=s.number,
            status=ShipmentStatus(s.status),
            eta=s.eta,
            delivery_window_start=s.delivery_window_start,
            delivery_window_end=s.delivery_window_end,
            origin_city=s.origin_city,
            origin_region=s.origin_region,
            destination_city=s.destination_city,
            destination_region=s.destination_region,
            progress=estimated_progress(s, utcnow()),
            events=[
                PublicTrackingEvent(
                    description=EVENT_LABELS.get(ShipmentStatus(e.status), "Update"),
                    city=e.location,
                    occurred_at=e.occurred_at,
                )
                for e in sorted(
                    (e for e in s.events if not (e.external_key or "").startswith(SENSOR_EVENT)),
                    key=lambda e: e.occurred_at,
                    reverse=True,
                )[:EVENTS_SHOWN]
            ],
        )


@router.get("/{token}/logo", **file_route(*IMAGES))
async def public_logo(
    token: str, request: Request, control: AsyncSession = Depends(get_control_session)
):
    """The shipping company's logo for its tracking page. Any bad link is a 404."""
    await public_ip_limiter.hit(client_ip(request))
    ids = read_share_token(token)
    if ids is None:
        raise NotFound(NOT_FOUND)
    tenant_id, _ = ids
    try:
        db_name = await tenant_db_for(control, tenant_id)
    except WorkspaceUnavailable as exc:
        raise NotFound(NOT_FOUND) from exc
    async with open_tenant_session(db_name) as session:
        return await logo_response(session, tenant_id)
