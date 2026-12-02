import re
import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_control_session, open_tenant_session, utcnow
from app.core.errors import NotFound
from app.core.outbox import Actor, set_actor
from app.core.ratelimit import RateLimiter, client_ip
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.identity.models import OPERATOR_ROLES, Organization
from app.modules.identity.provisioning import WorkspaceUnavailable, tenant_db_for
from app.modules.returns import service
from app.modules.returns.models import ReturnReason, ReturnRequest, ReturnStatus
from app.modules.shipments import service as shipments
from app.modules.shipments.models import Shipment
from app.modules.tracking.models import TrackingIndex

operators_only = require_role(OPERATOR_ROLES)
router = APIRouter(tags=["returns"])


async def _portal_actor() -> None:
    set_actor(Actor("customer", "Customer", source="Return portal"))


public_router = APIRouter(
    prefix="/v1/public/returns",
    tags=["returns (public)"],
    dependencies=[Depends(_portal_actor)],
)

# The public return page: per caller address, and per tracking number (guessing postal codes).
public_ip_limiter = RateLimiter("returns-ip", limit=30, window_seconds=60 * 60)
public_parcel_limiter = RateLimiter("returns-parcel", limit=10, window_seconds=60 * 60)


class ReturnItem(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    quantity: int = Field(ge=1, le=10_000)


class ReturnOut(BaseModel):
    id: uuid.UUID
    number: str
    status: ReturnStatus
    reason: ReturnReason
    reason_label: str
    notes: str
    items: list[ReturnItem]
    requested_by: str
    contact_email: str
    decision_note: str
    label_emailed_at: datetime | None
    received_at: datetime | None
    created_at: datetime
    shipment_id: uuid.UUID
    shipment_number: str
    tracking_number: str
    buyer_name: str
    buyer_city: str
    return_shipment_id: uuid.UUID | None
    return_shipment_number: str
    return_tracking_number: str
    return_shipment_status: str


class ReturnCounts(BaseModel):
    requested: int = 0
    approved: int = 0
    label_created: int = 0
    received: int = 0
    rejected: int = 0


class ReturnPage(BaseModel):
    items: list[ReturnOut]
    total: int
    counts: ReturnCounts


class ShipmentReturnsOut(BaseModel):
    returns: list[ReturnOut]
    return_of: ReturnOut | None = Field(description="Set when this shipment is a return")
    can_return: bool
    items: list[ReturnItem]


class StaffReturnIn(BaseModel):
    reason: ReturnReason
    notes: str = Field(default="", max_length=2000)
    items: list[ReturnItem] | None = None
    contact_email: EmailStr | None = Field(
        default=None, description="Where to email the label; defaults to the store order's buyer"
    )


class RejectIn(BaseModel):
    note: str = Field(default="", max_length=500)


class LookupIn(BaseModel):
    tracking_number: str = Field(min_length=4, max_length=64)
    postal_code: str = Field(min_length=2, max_length=20)


class PublicReturnIn(LookupIn):
    reason: ReturnReason
    notes: str = Field(default="", max_length=2000)
    items: list[ReturnItem] = Field(min_length=1, max_length=100)
    email: EmailStr


class ReasonOut(BaseModel):
    value: ReturnReason
    label: str


class LookupOut(BaseModel):
    company: str
    tracking_number: str
    delivered_at: datetime | None
    city: str
    items: list[ReturnItem]
    returnable: bool
    not_returnable_reason: str
    window_ends: datetime | None
    open_return: str = Field(description="Number of a return already open for this parcel")
    reasons: list[ReasonOut]


class PublicReturnOut(BaseModel):
    number: str
    status: ReturnStatus


async def _company(control: AsyncSession, tenant_id: uuid.UUID) -> str:
    org = await control.get(Organization, tenant_id)
    return org.name if org else "The store"


async def _out(
    session: AsyncSession, tenant_id: uuid.UUID, rows: list[ReturnRequest]
) -> list[ReturnOut]:
    ids = {r.shipment_id for r in rows} | {
        r.return_shipment_id for r in rows if r.return_shipment_id
    }
    found = {
        s.id: s
        for s in await session.scalars(
            select(Shipment).where(Shipment.tenant_id == tenant_id, Shipment.id.in_(ids))
        )
    }
    out = []
    for r in rows:
        s = found.get(r.shipment_id)
        ret = found.get(r.return_shipment_id) if r.return_shipment_id else None
        out.append(
            ReturnOut(
                id=r.id,
                number=r.number,
                status=r.status,
                reason=r.reason,
                reason_label=service.REASON_LABELS[ReturnReason(r.reason)],
                notes=r.notes,
                items=[ReturnItem.model_validate(i) for i in r.items],
                requested_by=r.requested_by,
                contact_email=r.contact_email,
                decision_note=r.decision_note,
                label_emailed_at=r.label_emailed_at,
                received_at=r.received_at,
                created_at=r.created_at,
                shipment_id=r.shipment_id,
                shipment_number=s.number if s else "",
                tracking_number=s.tracking_number if s else "",
                buyer_name=(s.destination_contact or s.destination_name) if s else "",
                buyer_city=s.destination_city if s else "",
                return_shipment_id=r.return_shipment_id,
                return_shipment_number=ret.number if ret else "",
                return_tracking_number=(
                    ret.tracking_number if ret and not ret.label_voided_at else ""
                ),
                return_shipment_status=ret.status if ret else "",
            )
        )
    return out


# ---------------------------------------------------------------- team


@router.get("/v1/returns", response_model=ReturnPage)
async def list_returns(
    status: ReturnStatus | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    rows, total, counts = await service.list_returns(
        session, tenant.tenant_id, status, limit, offset
    )
    return ReturnPage(
        items=await _out(session, tenant.tenant_id, rows),
        total=total,
        counts=ReturnCounts(**counts),
    )


@router.get("/v1/shipments/{shipment_id}/returns", response_model=ShipmentReturnsOut)
async def shipment_returns(
    shipment_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    shipment = await shipments.get_shipment(session, tenant.tenant_id, shipment_id)
    rows = await service.returns_for_shipment(session, tenant.tenant_id, shipment.id)
    return_of = await service.return_for_return_shipment(session, tenant.tenant_id, shipment.id)
    open_ = any(r.status in service.OPEN_STATUSES for r in rows)
    return ShipmentReturnsOut(
        returns=await _out(session, tenant.tenant_id, rows),
        return_of=(await _out(session, tenant.tenant_id, [return_of]))[0] if return_of else None,
        can_return=(
            return_of is None and not open_ and shipment.status in service.STAFF_RETURNABLE
        ),
        items=[
            ReturnItem.model_validate(i)
            for i in await service.returnable_items(session, tenant.tenant_id, shipment)
        ],
    )


@router.post("/v1/shipments/{shipment_id}/returns", response_model=ReturnOut, status_code=201)
async def create_return(
    shipment_id: uuid.UUID,
    body: StaffReturnIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Start a return from the team: approved right away, with a return shipment to label."""
    shipment = await shipments.get_shipment(session, tenant.tenant_id, shipment_id)
    rr = await service.create_return(
        session,
        tenant.tenant_id,
        shipment,
        reason=body.reason,
        notes=body.notes,
        items=[i.model_dump() for i in body.items] if body.items else None,
        contact_email=body.contact_email or "",
        by_buyer=False,
        company=await _company(control, tenant.tenant_id),
    )
    return (await _out(session, tenant.tenant_id, [rr]))[0]


@router.post("/v1/returns/{return_id}/approve", response_model=ReturnOut)
async def approve_return(
    return_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    rr = await service.get_return(session, tenant.tenant_id, return_id)
    rr = await service.approve(
        session, tenant.tenant_id, rr, company=await _company(control, tenant.tenant_id)
    )
    return (await _out(session, tenant.tenant_id, [rr]))[0]


@router.post("/v1/returns/{return_id}/reject", response_model=ReturnOut)
async def reject_return(
    return_id: uuid.UUID,
    body: RejectIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    rr = await service.get_return(session, tenant.tenant_id, return_id)
    rr = await service.reject(
        session, tenant.tenant_id, rr, body.note, company=await _company(control, tenant.tenant_id)
    )
    return (await _out(session, tenant.tenant_id, [rr]))[0]


@router.post("/v1/returns/{return_id}/received", response_model=ReturnOut)
async def mark_received(
    return_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    rr = await service.get_return(session, tenant.tenant_id, return_id)
    rr = await service.mark_received(session, tenant.tenant_id, rr)
    return (await _out(session, tenant.tenant_id, [rr]))[0]


@router.post("/v1/returns/{return_id}/email-label", response_model=ReturnOut)
async def email_label(
    return_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    rr = await service.get_return(session, tenant.tenant_id, return_id)
    rr = await service.email_label(
        session, tenant.tenant_id, rr, company=await _company(control, tenant.tenant_id)
    )
    return (await _out(session, tenant.tenant_id, [rr]))[0]


# ---------------------------------------------------------------- public return page

NOT_FOUND = "We couldn't find a parcel with that tracking number and postal code"


def _postal(value: str) -> str:
    return re.sub(r"[\s-]", "", value).upper()


async def _find_parcel(request: Request, control: AsyncSession, body: LookupIn):
    """The company and shipment for a tracking number, if the postal code matches its
    delivery address. Every failure gives the same answer, so numbers can't be probed."""
    tracking = body.tracking_number.strip().upper()
    await public_ip_limiter.hit(client_ip(request))
    await public_parcel_limiter.hit(tracking)
    owner = await control.get(TrackingIndex, tracking)
    if owner is None:
        raise NotFound(NOT_FOUND)
    try:
        db_name = await tenant_db_for(control, owner.tenant_id)
    except WorkspaceUnavailable as exc:
        raise NotFound(NOT_FOUND) from exc
    return owner.tenant_id, db_name, tracking


def _check(shipment: Shipment | None, body: LookupIn) -> Shipment:
    if shipment is None or _postal(shipment.destination_postal_code) != _postal(body.postal_code):
        raise NotFound(NOT_FOUND)
    return shipment


def _reasons() -> list[ReasonOut]:
    return [ReasonOut(value=r, label=service.REASON_LABELS[r]) for r in ReturnReason]


@public_router.post("/lookup", response_model=LookupOut)
async def lookup(
    body: LookupIn, request: Request, control: AsyncSession = Depends(get_control_session)
):
    """No sign-in: a buyer identifies the parcel by tracking number and delivery postal code."""
    tenant_id, db_name, tracking = await _find_parcel(request, control, body)
    async with open_tenant_session(db_name) as session:
        shipment = _check(await shipments.find_by_tracking_number(session, tracking), body)
        existing = await service.open_return(session, tenant_id, shipment.id)
        delivered = shipment.status == "delivered"
        ends = service.return_window_ends(shipment) if delivered else None
        reason = ""
        if not delivered:
            reason = "Returns can be requested once the parcel has been delivered."
        elif ends and utcnow() > ends:
            reason = "The return window for this parcel has closed."
        elif existing is not None:
            reason = f"Return {existing.number} is already open for this parcel."
        return LookupOut(
            company=await _company(control, tenant_id),
            tracking_number=tracking,
            delivered_at=shipment.eta if delivered else None,
            city=shipment.destination_city,
            items=[
                ReturnItem.model_validate(i)
                for i in await service.returnable_items(session, tenant_id, shipment)
            ],
            returnable=not reason,
            not_returnable_reason=reason,
            window_ends=ends,
            open_return=existing.number if existing else "",
            reasons=_reasons(),
        )


@public_router.post("", response_model=PublicReturnOut, status_code=201)
async def request_return(
    body: PublicReturnIn, request: Request, control: AsyncSession = Depends(get_control_session)
):
    tenant_id, db_name, tracking = await _find_parcel(request, control, body)
    async with open_tenant_session(db_name) as session:
        shipment = _check(await shipments.find_by_tracking_number(session, tracking), body)
        rr = await service.create_return(
            session,
            tenant_id,
            shipment,
            reason=body.reason,
            notes=body.notes,
            items=[i.model_dump() for i in body.items],
            contact_email=str(body.email),
            by_buyer=True,
            company=await _company(control, tenant_id),
        )
        return PublicReturnOut(number=rr.number, status=rr.status)
