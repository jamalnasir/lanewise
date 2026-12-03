"""Exceptions a person logs by hand ("Log exception" on the Exceptions page).

Logging one can also, if asked: put it on the shipment's timeline, mark the load at high risk,
and have the Customer agent draft an update to the customer, which waits for approval like any
other agent email. Photos are saved as documents on the shipment.
"""

import base64
import binascii
import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.db import get_control_session, utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.core.storage import get_storage
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.crm.models import Customer
from app.modules.identity.models import OPERATOR_ROLES, Organization, User
from app.modules.insights.models import ReportedException
from app.modules.shipments.models import RiskLevel, Shipment, ShipmentEvent
from app.modules.shipments.state import ACTIVE_STATUSES

router = APIRouter(prefix="/v1/exceptions/reported", tags=["insights"])
operators_only = require_role(OPERATOR_ROLES)

ExceptionType = Literal["delay", "temperature", "damage", "shortage", "breakdown", "other"]
TYPE_LABEL = {
    "delay": "Delay",
    "temperature": "Temperature",
    "damage": "Damage",
    "shortage": "Shortage",
    "breakdown": "Breakdown",
    "other": "Other",
}
PHOTO_TYPES = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic"}
MAX_PHOTO = 10 * 1024 * 1024


class PhotoIn(BaseModel):
    filename: str = Field(min_length=1, max_length=200)
    content_type: str
    data_base64: str


class ReportIn(BaseModel):
    shipment_id: uuid.UUID
    type: ExceptionType
    severity: Literal["low", "medium", "high", "critical"]
    description: str = Field(min_length=3, max_length=2000)
    add_to_timeline: bool = True
    mark_at_risk: bool = False
    draft_customer_update: bool = False
    photos: list[PhotoIn] = Field(default_factory=list, max_length=5)


class ReportOut(BaseModel):
    id: uuid.UUID
    shipment_id: uuid.UUID
    shipment_number: str
    type: str
    severity: str
    description: str
    status: str
    reported_by: str
    created_at: datetime
    done: list[str]  # what else happened, in words
    suggestion_id: uuid.UUID | None = None


class ResolveIn(BaseModel):
    resolution: str = Field(default="", max_length=500)


def type_label(t: str) -> str:
    return TYPE_LABEL.get(t, t.capitalize())


async def _user_name(control: AsyncSession, tenant: TenantContext) -> str:
    user = await control.get(User, tenant.user_id)
    return user.name if user else ""


@router.post("", response_model=ReportOut, status_code=status.HTTP_201_CREATED)
async def log_exception(
    body: ReportIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    from app.modules.ai.agents import get_settings_row, signoff
    from app.modules.ai.models import AgentSuggestion
    from app.modules.ai.policy import effective_level
    from app.modules.documents.api import _safe_name
    from app.modules.documents.models import Document, DocumentKind

    t = tenant.tenant_id
    s = await session.scalar(
        select(Shipment).where(Shipment.tenant_id == t, Shipment.id == body.shipment_id)
    )
    if s is None:
        raise NotFound("Shipment not found")
    photos: list[tuple[PhotoIn, bytes, str]] = []
    for p in body.photos:
        ext = PHOTO_TYPES.get(p.content_type.lower())
        if ext is None:
            raise DomainError("Photos must be JPEG, PNG, WebP or HEIC")
        try:
            data = base64.b64decode(p.data_base64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise DomainError(f"{p.filename} couldn't be read") from exc
        if not data or len(data) > MAX_PHOTO:
            raise DomainError(f"{p.filename}: photos can be up to 10 MB")
        photos.append((p, data, ext))

    who = await _user_name(control, tenant)
    r = ReportedException(
        tenant_id=t,
        shipment_id=s.id,
        type=body.type,
        severity=body.severity,
        description=body.description.strip(),
        reported_by=who,
    )
    session.add(r)
    done: list[str] = []
    label = type_label(body.type)
    if body.add_to_timeline:
        session.add(
            ShipmentEvent(
                tenant_id=t,
                shipment_id=s.id,
                status=s.status,
                description=f"Exception logged · {label}: {r.description}"[:300],
                occurred_at=utcnow(),
            )
        )
        done.append("Added to the shipment's timeline")
    if body.mark_at_risk:
        if s.status in ACTIVE_STATUSES:
            s.risk_level = RiskLevel.HIGH
            s.risk_source = "exception"
            done.append(f"{s.number} marked at high risk")
        else:
            done.append(f"{s.number} isn't active, so its risk wasn't changed")
    for p, data, ext in photos:
        doc_id = uuid.uuid4()
        key = f"{t}/documents/{doc_id}.{ext}"
        await get_storage().put(key, data, p.content_type.lower())
        session.add(
            Document(
                id=doc_id,
                tenant_id=t,
                kind=DocumentKind.PHOTO,
                filename=_safe_name(p.filename, ext),
                content_type=p.content_type.lower(),
                size_bytes=len(data),
                storage_key=key,
                shipment_id=s.id,
                driver_id=s.driver_id,
                notes=f"{label} exception photo",
                uploaded_by=who,
            )
        )
    if photos:
        done.append(f"{len(photos)} photo{'s' if len(photos) != 1 else ''} saved to the documents")
    await session.flush()

    suggestion_id = None
    if body.draft_customer_update:
        customer = await session.scalar(
            select(Customer)
            .where(Customer.tenant_id == t, Customer.id == s.customer_id)
            .options(selectinload(Customer.contacts))
        )
        contact = None
        if customer is not None:
            contact = next(
                (x for x in customer.contacts if x.is_primary and x.email), None
            ) or next((x for x in customer.contacts if x.email), None)
        if contact is None:
            done.append("No customer update drafted: the customer has no contact with an email")
        else:
            org = await control.get(Organization, t)
            company = org.name if org else "Lanewise"
            ref = s.customer_reference or s.number
            first = contact.name.split(" ")[0] if contact.name else "there"
            text = (
                f"Hi {first},\n\nA quick update on {ref} to {s.destination_name} in "
                f"{s.destination_city}: {r.description}\n\nWe're on it and will let you know as "
                f"soon as we have more.\n\n{signoff(company)}"
            )
            row = await get_settings_row(session, t)
            sug = AgentSuggestion(
                tenant_id=t,
                agent="customer",
                kind="email_customer",
                dedupe_key=f"logged:{r.id}",
                title=f"Email {contact.name} at {customer.name} about {s.number}",
                body=text,
                impact=f"{label} exception",
                action={
                    "type": "email_customer",
                    "customer_id": str(customer.id),
                    "contact_id": str(contact.id),
                    "to": contact.email,
                    "subject": f"Update on {ref}",
                },
                engine="rules",
                note=f"Drafted when {who or 'someone'} logged the exception",
                href=f"/shipments/{s.id}",
                ref=s.number,
                level=effective_level(row, "email_customer"),
            )
            session.add(sug)
            await session.flush()
            suggestion_id = sug.id
            done.append(f"Update to {customer.name} drafted; it waits for your review")
    record_event(
        session, t, "exception.logged", str(r.id), {"shipment": str(s.id), "type": body.type}
    )
    await session.commit()
    return ReportOut(
        id=r.id,
        shipment_id=s.id,
        shipment_number=s.number,
        type=r.type,
        severity=r.severity,
        description=r.description,
        status=r.status,
        reported_by=r.reported_by,
        created_at=r.created_at,
        done=done,
        suggestion_id=suggestion_id,
    )


@router.get("", response_model=list[ReportOut])
async def list_reported(
    shipment_id: uuid.UUID,
    status_: Literal["open", "resolved", "all"] = Query(default="open", alias="status"),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Exceptions logged for one shipment (by people, or by the warehouse when a label was
    bought for stock that wasn't on the shelves), newest first."""
    s = await session.scalar(
        select(Shipment).where(Shipment.tenant_id == tenant.tenant_id, Shipment.id == shipment_id)
    )
    if s is None:
        raise NotFound("Shipment not found")
    q = select(ReportedException).where(
        ReportedException.tenant_id == tenant.tenant_id, ReportedException.shipment_id == s.id
    )
    if status_ != "all":
        q = q.where(ReportedException.status == status_)
    return [
        ReportOut(
            id=r.id,
            shipment_id=s.id,
            shipment_number=s.number,
            type=r.type,
            severity=r.severity,
            description=r.description,
            status=r.status,
            reported_by=r.reported_by,
            created_at=r.created_at,
            done=[],
        )
        for r in await session.scalars(q.order_by(ReportedException.created_at.desc()))
    ]


@router.post("/{report_id}/resolve", status_code=status.HTTP_204_NO_CONTENT)
async def resolve(
    report_id: uuid.UUID,
    body: ResolveIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    r = await session.scalar(
        select(ReportedException).where(
            ReportedException.tenant_id == tenant.tenant_id, ReportedException.id == report_id
        )
    )
    if r is None:
        raise NotFound("Exception not found")
    if r.status == "resolved":
        raise DomainError("It's already resolved")
    r.status = "resolved"
    r.resolved_by = await _user_name(control, tenant)
    r.resolved_at = utcnow()
    r.resolution = body.resolution.strip()
    record_event(session, tenant.tenant_id, "exception.resolved", str(r.id), {})
    await session.commit()
