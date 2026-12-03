"""Booking requests: created from the customer portal, booked or declined by the team."""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import current_actor, record_event
from app.modules.bookings.models import BookingRequest, BookingStatus
from app.modules.shipments import service as shipments
from app.modules.shipments.models import Shipment
from app.modules.shipments.schemas import ShipmentCreate, StopIn


class StopRequest(BaseModel):
    name: str = Field(min_length=1, max_length=160, description="Company or place")
    contact: str = Field(default="", max_length=120)
    line1: str = Field(min_length=1, max_length=160)
    city: str = Field(min_length=1, max_length=120)
    region: str = Field(min_length=1, max_length=40)
    postal_code: str = Field(min_length=1, max_length=20)
    country: str = Field(default="US", min_length=2, max_length=2)
    phone: str = Field(default="", max_length=30)
    window_start: datetime
    window_end: datetime

    @model_validator(mode="after")
    def _window(self) -> "StopRequest":
        if self.window_start.tzinfo is None or self.window_end.tzinfo is None:
            raise ValueError("Times need a time zone")
        if self.window_end <= self.window_start:
            raise ValueError("The window must end after it starts")
        return self


class BookingRequestIn(BaseModel):
    customer_reference: str = Field(default="", max_length=80, description="Your PO or order")
    pickup: StopRequest
    delivery: StopRequest
    pallets: int = Field(default=0, ge=0, le=60)
    weight_lb: int = Field(gt=0, le=100_000)
    length_in: Decimal | None = Field(default=None, gt=0, le=200)
    width_in: Decimal | None = Field(default=None, gt=0, le=200)
    height_in: Decimal | None = Field(default=None, gt=0, le=200)
    commodity: str = Field(default="", max_length=120)
    notes: str = Field(default="", max_length=2000, description="Anything the team should know")

    @model_validator(mode="after")
    def _order(self) -> "BookingRequestIn":
        if self.delivery.window_end <= self.pickup.window_start:
            raise ValueError("Delivery must end after pickup starts")
        if self.pickup.window_end < utcnow():
            raise ValueError("The pickup window has already passed")
        return self


def _stop_json(s: StopRequest) -> dict[str, Any]:
    d = s.model_dump()
    d["country"] = d["country"].upper()
    d["window_start"] = s.window_start.isoformat()
    d["window_end"] = s.window_end.isoformat()
    return d


async def _next_number(session: AsyncSession, t: uuid.UUID) -> str:
    n = await session.scalar(
        select(func.count()).select_from(BookingRequest).where(BookingRequest.tenant_id == t)
    )
    return f"BR-{1001 + int(n or 0)}"


async def create(
    session: AsyncSession,
    t: uuid.UUID,
    customer_id: uuid.UUID,
    body: BookingRequestIn,
    *,
    name: str,
    email: str,
) -> BookingRequest:
    r = BookingRequest(
        tenant_id=t,
        number=await _next_number(session, t),
        customer_id=customer_id,
        requested_by_name=name[:160],
        requested_by_email=email[:254],
        customer_reference=body.customer_reference.strip(),
        pickup=_stop_json(body.pickup),
        delivery=_stop_json(body.delivery),
        pallets=body.pallets,
        weight_lb=body.weight_lb,
        length_in=body.length_in,
        width_in=body.width_in,
        height_in=body.height_in,
        commodity=body.commodity.strip(),
        notes=body.notes.strip(),
    )
    session.add(r)
    await session.flush()
    record_event(
        session,
        t,
        "booking.requested",
        str(r.id),
        {"number": r.number, "customer_id": str(customer_id), "by": email},
    )
    await session.commit()
    return r


async def get(session: AsyncSession, t: uuid.UUID, request_id: uuid.UUID) -> BookingRequest:
    r = await session.scalar(
        select(BookingRequest).where(BookingRequest.tenant_id == t, BookingRequest.id == request_id)
    )
    if r is None:
        raise NotFound("Booking request not found")
    return r


def _pending(r: BookingRequest) -> None:
    if r.status != BookingStatus.PENDING:
        raise DomainError(f"{r.number} is {r.status} already")


async def book(session: AsyncSession, t: uuid.UUID, r: BookingRequest) -> Shipment:
    """Creates the shipment exactly as requested (booked); the team can change it after."""
    _pending(r)
    s = await shipments.create_shipment(
        session,
        t,
        ShipmentCreate(
            customer_id=r.customer_id,
            customer_reference=r.customer_reference,
            pickup=StopIn(**r.pickup),
            delivery=StopIn(**r.delivery),
            pallets=r.pallets,
            weight_lb=r.weight_lb,
            length_in=r.length_in,
            width_in=r.width_in,
            height_in=r.height_in,
            commodity=r.commodity,
            special_instructions=r.notes,
            book=True,
        ),
    )
    r.status = BookingStatus.BOOKED
    r.shipment_id = s.id
    r.decided_by_name = current_actor().name[:120]
    r.decided_at = utcnow()
    record_event(
        session, t, "booking.booked", str(r.id), {"number": r.number, "shipment": s.number}
    )
    await session.commit()
    return s


async def decline(session: AsyncSession, t: uuid.UUID, r: BookingRequest, note: str) -> None:
    _pending(r)
    if not note.strip():
        raise DomainError("Say why, so the customer knows what to do next")
    r.status = BookingStatus.DECLINED
    r.decision_note = note.strip()[:500]
    r.decided_by_name = current_actor().name[:120]
    r.decided_at = utcnow()
    record_event(session, t, "booking.declined", str(r.id), {"number": r.number})
    await session.commit()


async def cancel(session: AsyncSession, t: uuid.UUID, r: BookingRequest) -> None:
    """The customer withdraws a request nobody has acted on yet."""
    _pending(r)
    r.status = BookingStatus.CANCELLED
    r.decided_by_name = r.requested_by_name
    r.decided_at = utcnow()
    record_event(session, t, "booking.cancelled", str(r.id), {"number": r.number})
    await session.commit()
