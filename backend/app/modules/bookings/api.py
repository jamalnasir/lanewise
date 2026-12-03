"""Booking requests, for the team: list them, book one (creates the shipment) or decline it."""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.bookings import service as bookings
from app.modules.bookings.models import BookingRequest, BookingStatus
from app.modules.crm.queries import customer_names
from app.modules.identity.models import OPERATOR_ROLES
from app.modules.shipments.models import Shipment

router = APIRouter(prefix="/v1/booking-requests", tags=["shipments"])
operators_only = require_role(OPERATOR_ROLES)


class BookingStopOut(BaseModel):
    name: str
    contact: str
    line1: str
    city: str
    region: str
    postal_code: str
    country: str
    phone: str
    window_start: datetime
    window_end: datetime


class BookingRequestOut(BaseModel):
    id: uuid.UUID
    number: str
    status: BookingStatus
    customer_id: uuid.UUID
    customer_name: str
    requested_by_name: str
    requested_by_email: str
    customer_reference: str
    pickup: BookingStopOut
    delivery: BookingStopOut
    pallets: int
    weight_lb: int
    length_in: Decimal | None
    width_in: Decimal | None
    height_in: Decimal | None
    commodity: str
    notes: str
    shipment_id: uuid.UUID | None
    shipment_number: str
    decided_by_name: str
    decided_at: datetime | None
    decision_note: str
    created_at: datetime


class BookingRequestPage(BaseModel):
    items: list[BookingRequestOut]
    total: int
    pending: int = Field(description="Waiting for the team, across all customers")


class DeclineIn(BaseModel):
    note: str = Field(min_length=1, max_length=500, description="Shown to the customer")


async def requests_out(
    session: AsyncSession, t: uuid.UUID, rows: list[BookingRequest]
) -> list[BookingRequestOut]:
    names = await customer_names(session, t, {r.customer_id for r in rows})
    sids = [r.shipment_id for r in rows if r.shipment_id]
    numbers: dict[Any, str] = {}
    if sids:
        numbers = dict(
            (
                await session.execute(
                    select(Shipment.id, Shipment.number).where(
                        Shipment.tenant_id == t, Shipment.id.in_(sids)
                    )
                )
            ).all()
        )
    return [
        BookingRequestOut(
            id=r.id,
            number=r.number,
            status=BookingStatus(r.status),
            customer_id=r.customer_id,
            customer_name=names.get(r.customer_id, ""),
            requested_by_name=r.requested_by_name,
            requested_by_email=r.requested_by_email,
            customer_reference=r.customer_reference,
            pickup=BookingStopOut(**r.pickup),
            delivery=BookingStopOut(**r.delivery),
            pallets=r.pallets,
            weight_lb=r.weight_lb,
            length_in=r.length_in,
            width_in=r.width_in,
            height_in=r.height_in,
            commodity=r.commodity,
            notes=r.notes,
            shipment_id=r.shipment_id,
            shipment_number=numbers.get(r.shipment_id, "") if r.shipment_id else "",
            decided_by_name=r.decided_by_name,
            decided_at=r.decided_at,
            decision_note=r.decision_note,
            created_at=r.created_at,
        )
        for r in rows
    ]


@router.get("", response_model=BookingRequestPage)
async def list_requests(
    status: Literal["pending", "booked", "declined", "cancelled", "all"] = "pending",
    customer_id: uuid.UUID | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0, le=100_000),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Shipments customers asked for from the customer portal, newest first."""
    t = tenant.tenant_id
    q = select(BookingRequest).where(BookingRequest.tenant_id == t)
    if status != "all":
        q = q.where(BookingRequest.status == status)
    if customer_id:
        q = q.where(BookingRequest.customer_id == customer_id)
    total = await session.scalar(select(func.count()).select_from(q.subquery()))
    pending = await session.scalar(
        select(func.count()).where(
            BookingRequest.tenant_id == t, BookingRequest.status == BookingStatus.PENDING
        )
    )
    rows = list(
        await session.scalars(
            q.order_by(BookingRequest.created_at.desc()).limit(limit).offset(offset)
        )
    )
    return BookingRequestPage(
        items=await requests_out(session, t, rows), total=total or 0, pending=pending or 0
    )


@router.get("/{request_id}", response_model=BookingRequestOut)
async def get_request(
    request_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    r = await bookings.get(session, tenant.tenant_id, request_id)
    return (await requests_out(session, tenant.tenant_id, [r]))[0]


@router.post("/{request_id}/book", response_model=BookingRequestOut)
async def book_request(
    request_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Books the shipment exactly as requested; change it afterwards like any shipment."""
    r = await bookings.get(session, tenant.tenant_id, request_id)
    await bookings.book(session, tenant.tenant_id, r)
    return (await requests_out(session, tenant.tenant_id, [r]))[0]


@router.post("/{request_id}/decline", response_model=BookingRequestOut)
async def decline_request(
    request_id: uuid.UUID,
    body: DeclineIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    r = await bookings.get(session, tenant.tenant_id, request_id)
    await bookings.decline(session, tenant.tenant_id, r, body.note)
    return (await requests_out(session, tenant.tenant_id, [r]))[0]


ROUTERS = [router]
