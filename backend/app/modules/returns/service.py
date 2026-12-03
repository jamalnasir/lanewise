"""Return requests, return shipments and the emails buyers get about them."""

import logging
import uuid
from datetime import timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.db import utcnow
from app.core.email import EmailMessage, get_email_sender
from app.core.errors import Conflict, DomainError, NotFound
from app.core.outbox import record_event
from app.modules.customs import service as customs_service
from app.modules.customs.schemas import CustomsIn, CustomsItemIn
from app.modules.orders.models import ChannelOrder
from app.modules.returns.models import (
    OPEN_STATUSES,
    ReturnReason,
    ReturnRequest,
    ReturnStatus,
)
from app.modules.shipments import labels
from app.modules.shipments import service as shipments
from app.modules.shipments.models import Shipment, ShipmentStatus
from app.modules.shipments.schemas import ShipmentCreate, StopIn

log = logging.getLogger(__name__)

REASON_LABELS = {
    ReturnReason.DAMAGED: "Arrived damaged",
    ReturnReason.WRONG_ITEM: "Wrong item sent",
    ReturnReason.NOT_AS_DESCRIBED: "Not as described",
    ReturnReason.DOESNT_FIT: "Doesn't fit",
    ReturnReason.NO_LONGER_NEEDED: "No longer needed",
    ReturnReason.OTHER: "Other",
}
# Shipments a return can be made for (the team may also return failed deliveries).
STAFF_RETURNABLE = (ShipmentStatus.DELIVERED, ShipmentStatus.FAILED)


# ---------------------------------------------------------------- lookups


async def get_return(
    session: AsyncSession, tenant_id: uuid.UUID, return_id: uuid.UUID
) -> ReturnRequest:
    rr = await session.scalar(
        select(ReturnRequest).where(
            ReturnRequest.tenant_id == tenant_id, ReturnRequest.id == return_id
        )
    )
    if rr is None:
        raise NotFound("Return not found")
    return rr


async def returns_for_shipment(
    session: AsyncSession, tenant_id: uuid.UUID, shipment_id: uuid.UUID
) -> list[ReturnRequest]:
    return list(
        await session.scalars(
            select(ReturnRequest)
            .where(ReturnRequest.tenant_id == tenant_id, ReturnRequest.shipment_id == shipment_id)
            .order_by(ReturnRequest.created_at.desc())
        )
    )


async def return_for_return_shipment(
    session: AsyncSession, tenant_id: uuid.UUID, shipment_id: uuid.UUID
) -> ReturnRequest | None:
    return await session.scalar(
        select(ReturnRequest).where(
            ReturnRequest.tenant_id == tenant_id,
            ReturnRequest.return_shipment_id == shipment_id,
        )
    )


async def open_return(
    session: AsyncSession, tenant_id: uuid.UUID, shipment_id: uuid.UUID
) -> ReturnRequest | None:
    return await session.scalar(
        select(ReturnRequest).where(
            ReturnRequest.tenant_id == tenant_id,
            ReturnRequest.shipment_id == shipment_id,
            ReturnRequest.status.in_(OPEN_STATUSES),
        )
    )


async def list_returns(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    status: ReturnStatus | None,
    limit: int,
    offset: int,
) -> tuple[list[ReturnRequest], int, dict[str, int]]:
    base = select(ReturnRequest).where(ReturnRequest.tenant_id == tenant_id)
    stmt = base.where(ReturnRequest.status == status) if status else base
    total = await session.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = await session.scalars(
        stmt.order_by(ReturnRequest.created_at.desc()).limit(limit).offset(offset)
    )
    counts = dict(
        (
            await session.execute(
                select(ReturnRequest.status, func.count())
                .where(ReturnRequest.tenant_id == tenant_id)
                .group_by(ReturnRequest.status)
            )
        ).all()
    )
    return (
        list(rows),
        int(total or 0),
        {s.value: int(counts.get(s.value, 0)) for s in ReturnStatus},
    )


async def returnable_items(
    session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment
) -> list[dict[str, Any]]:
    """What the parcel contained: the store order's lines, else the shipment's commodity."""
    order = await session.scalar(
        select(ChannelOrder).where(
            ChannelOrder.tenant_id == tenant_id, ChannelOrder.shipment_id == shipment.id
        )
    )
    if order is not None and order.items:
        return [{"title": i["title"], "quantity": int(i["quantity"])} for i in order.items]
    return [{"title": shipment.commodity or "Shipment contents", "quantity": 1}]


async def _buyer_email(session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment) -> str:
    order = await session.scalar(
        select(ChannelOrder.email).where(
            ChannelOrder.tenant_id == tenant_id, ChannelOrder.shipment_id == shipment.id
        )
    )
    return order or ""


def return_window_ends(shipment: Shipment):
    """Buyers can ask within RETURN_WINDOW_DAYS of delivery."""
    delivered = shipment.eta or shipment.delivery_window_end
    return delivered + timedelta(days=get_settings().return_window_days)


def _clean_items(
    requested: list[dict[str, Any]] | None, available: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    if not requested:
        return available
    limits = {i["title"]: int(i["quantity"]) for i in available}
    out = []
    for item in requested:
        title, qty = item["title"], int(item["quantity"])
        if title not in limits:
            raise DomainError(f"'{title}' wasn't in this shipment")
        if not 1 <= qty <= limits[title]:
            raise DomainError(f"Return between 1 and {limits[title]} of '{title}'")
        out.append({"title": title, "quantity": qty})
    return out


async def _next_number(session: AsyncSession, tenant_id: uuid.UUID) -> str:
    count = await session.scalar(
        select(func.count()).select_from(ReturnRequest).where(ReturnRequest.tenant_id == tenant_id)
    )
    return f"RMA-{1001 + int(count or 0)}"


# ---------------------------------------------------------------- create / decide


async def create_return(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    shipment: Shipment,
    *,
    reason: ReturnReason,
    notes: str,
    items: list[dict[str, Any]] | None,
    contact_email: str,
    by_buyer: bool,
    company: str,
    requested_by: str | None = None,  # "customer": the shipper, from the customer portal
) -> ReturnRequest:
    if await return_for_return_shipment(session, tenant_id, shipment.id) is not None:
        raise DomainError("This is already a return shipment")
    if by_buyer:
        if shipment.status != ShipmentStatus.DELIVERED:
            raise DomainError("A return can be requested once the parcel has been delivered")
        if utcnow() > return_window_ends(shipment):
            raise DomainError(
                f"The {get_settings().return_window_days}-day return window for this "
                "parcel has closed"
            )
    elif shipment.status not in STAFF_RETURNABLE:
        raise DomainError("Only delivered or failed shipments can be returned")
    existing = await open_return(session, tenant_id, shipment.id)
    if existing is not None:
        raise Conflict(f"{existing.number} is already open for this shipment")

    rr = ReturnRequest(
        tenant_id=tenant_id,
        number=await _next_number(session, tenant_id),
        shipment_id=shipment.id,
        reason=reason,
        notes=notes.strip(),
        items=_clean_items(items, await returnable_items(session, tenant_id, shipment)),
        requested_by=requested_by or ("buyer" if by_buyer else "staff"),
        contact_email=(contact_email.strip() or await _buyer_email(session, tenant_id, shipment)),
    )
    session.add(rr)
    await session.flush()
    record_event(
        session,
        tenant_id,
        "return.requested",
        str(rr.id),
        {"number": rr.number, "shipment": shipment.number, "by": rr.requested_by},
    )
    await session.commit()
    if by_buyer:
        await _email(
            rr,
            f"We received your return request {rr.number}",
            f"Thanks. {company} has your request to return shipment "
            f"{shipment.tracking_number or shipment.number}.\n\n"
            "Once it's approved, you'll get an email with a prepaid return label to print.",
        )
    else:
        await approve(session, tenant_id, rr, company=company)
    return rr


def _reverse_stop(name: str, contact: str, s: Shipment, prefix: str, start, end) -> StopIn:
    get = lambda field: getattr(s, f"{prefix}_{field}")  # noqa: E731
    return StopIn(
        name=name,
        contact=contact,
        line1=get("line1"),
        city=get("city"),
        region=get("region"),
        postal_code=get("postal_code"),
        country=get("country"),
        phone=get("phone"),
        window_start=start,
        window_end=end,
    )


async def _copy_customs(
    session: AsyncSession, tenant_id: uuid.UUID, original: Shipment, ret: Shipment, number: str
) -> None:
    d = await customs_service.get_declaration(session, tenant_id, original.id)
    if d is None:
        return
    body = CustomsIn(
        contents_type="returned_goods",
        incoterm="DAP",
        currency=d.currency,
        invoice_number=number,
        exporter_tax_id=d.importer_tax_id,
        importer_tax_id=d.exporter_tax_id,
        items=[
            CustomsItemIn(
                description=i.description,
                quantity=i.quantity,
                unit_value=i.unit_value,
                weight_lb=i.weight_lb,
                origin_country=i.origin_country,
                hs_code=i.hs_code,
                sku=i.sku,
            )
            for i in d.items
        ],
    )
    await customs_service.save_declaration(session, tenant_id, ret, body)


async def approve(
    session: AsyncSession, tenant_id: uuid.UUID, rr: ReturnRequest, *, company: str
) -> ReturnRequest:
    """Creates the return shipment: the original route reversed, as a draft to label."""
    if rr.status != ReturnStatus.REQUESTED:
        raise DomainError(f"{rr.number} is {rr.status.replace('_', ' ')}")
    original = await shipments.get_shipment(session, tenant_id, rr.shipment_id)
    start = utcnow().replace(minute=0, second=0, microsecond=0) + timedelta(days=1)
    receiver = original.destination_contact or original.destination_name
    qty = sum(int(i["quantity"]) for i in rr.items)
    data = ShipmentCreate(
        customer_id=original.customer_id,
        customer_reference=f"Return {rr.number} · {original.number}"[:80],
        pickup=_reverse_stop(
            receiver[:160], "", original, "destination", start, start + timedelta(hours=8)
        ),
        delivery=_reverse_stop(
            original.origin_name,
            "Returns",
            original,
            "origin",
            start + timedelta(days=1),
            start + timedelta(days=10),
        ),
        weight_lb=max(original.weight_lb, 1),
        length_in=original.length_in,
        width_in=original.width_in,
        height_in=original.height_in,
        commodity=f"Return: {qty} item{'s' if qty != 1 else ''} · {original.commodity}"[:120],
        special_instructions=f"Return {rr.number}: {REASON_LABELS[rr.reason]}",
        book=False,
    )
    ret = await shipments.create_shipment(session, tenant_id, data)
    rr.return_shipment_id = ret.id
    rr.status = ReturnStatus.APPROVED
    record_event(
        session,
        tenant_id,
        "return.approved",
        str(rr.id),
        {"number": rr.number, "shipment": ret.number},
    )
    await session.commit()
    if customs_service.required_for(ret):
        try:
            await _copy_customs(session, tenant_id, original, ret, rr.number)
        except Exception:  # the team can declare it on the return shipment
            log.exception("could not copy customs to return %s", rr.number)
            await session.rollback()
    return rr


async def reject(
    session: AsyncSession, tenant_id: uuid.UUID, rr: ReturnRequest, note: str, *, company: str
) -> ReturnRequest:
    if rr.status != ReturnStatus.REQUESTED:
        raise DomainError(f"{rr.number} is {rr.status.replace('_', ' ')}")
    rr.status = ReturnStatus.REJECTED
    rr.decision_note = note.strip()[:500]
    record_event(session, tenant_id, "return.rejected", str(rr.id), {"number": rr.number})
    await session.commit()
    await _email(
        rr,
        f"About your return request {rr.number}",
        f"{company} can't accept this return."
        + (f"\n\n{rr.decision_note}" if rr.decision_note else "")
        + "\n\nReply to the store if you have questions.",
    )
    return rr


async def mark_received(
    session: AsyncSession, tenant_id: uuid.UUID, rr: ReturnRequest
) -> ReturnRequest:
    if rr.status not in (ReturnStatus.APPROVED, ReturnStatus.LABEL_CREATED):
        raise DomainError(f"{rr.number} is {rr.status.replace('_', ' ')}")
    rr.status = ReturnStatus.RECEIVED
    rr.received_at = utcnow()
    record_event(session, tenant_id, "return.received", str(rr.id), {"number": rr.number})
    await session.commit()
    return rr


# ---------------------------------------------------------------- labels and email


async def _email(rr: ReturnRequest, subject: str, text: str, attachments: tuple = ()) -> bool:
    if not rr.contact_email:
        return False
    await get_email_sender().send(
        EmailMessage(to=rr.contact_email, subject=subject, text=text, attachments=attachments)
    )
    return True


async def email_label(
    session: AsyncSession, tenant_id: uuid.UUID, rr: ReturnRequest, *, company: str
) -> ReturnRequest:
    if rr.status != ReturnStatus.LABEL_CREATED or rr.return_shipment_id is None:
        raise DomainError("Buy the return label first")
    if not rr.contact_email:
        raise DomainError("There's no email address for this return")
    ret = await shipments.get_shipment(session, tenant_id, rr.return_shipment_id)
    data, content_type, filename = await labels.label_file(ret)
    await _email(
        rr,
        f"Your return label for {rr.number}",
        f"{company} approved your return. Your prepaid {ret.service or ret.carrier} label is "
        "attached.\n\n"
        "Print it, tape it over any old labels on the box, and drop the parcel off with "
        f"{ret.carrier.upper() if len(ret.carrier) <= 4 else ret.carrier.title()} "
        f"or hand it to them on a pickup.\n\nReturn tracking number: {ret.tracking_number}",
        attachments=((f"{rr.number}-label.{filename.rsplit('.', 1)[-1]}", data, content_type),),
    )
    rr.label_emailed_at = utcnow()
    await session.commit()
    return rr


async def label_bought(
    session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment, *, company: str
) -> None:
    rr = await return_for_return_shipment(session, tenant_id, shipment.id)
    if rr is None or rr.status not in (ReturnStatus.APPROVED, ReturnStatus.LABEL_CREATED):
        return
    rr.status = ReturnStatus.LABEL_CREATED
    rr.label_emailed_at = None
    await session.commit()
    if rr.contact_email:
        await email_label(session, tenant_id, rr, company=company)


async def label_voided(session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment) -> None:
    rr = await return_for_return_shipment(session, tenant_id, shipment.id)
    if rr is not None and rr.status == ReturnStatus.LABEL_CREATED:
        rr.status = ReturnStatus.APPROVED
        rr.label_emailed_at = None
        await session.commit()
