"""Email alerts for customer portal users.

Events the app already records (outbox) become short emails to the people at the customer the
event is about, under the company's customer-facing name:

  delivered   a shipment was delivered
  problems    a delivery failed, a sensor read outside the temperature range, or a sensor
              with a shipment stopped reporting
  requests    a booking request was booked or declined; a portal return approved or rejected
  low_stock   products newly at or below their low-stock level (checked on a schedule; each
              SKU is mentioned once until it recovers)

Every alert is on until the person turns it off in the portal. Only people with an active
account and a password get them.
"""

import logging
import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.email import EmailMessage, EmailSender, get_email_sender
from app.core.outbox import OutboxEvent
from app.modules.identity.models import Organization
from app.modules.portal.models import PortalUser

log = logging.getLogger("portal-alerts")

KINDS = {
    "delivered": "When a shipment is delivered",
    "problems": "When a delivery fails, goods leave their temperature range, or a "
    "shipment's sensor stops reporting",
    "requests": "When the team answers a booking or return request",
    "low_stock": "When products run low in the warehouse (once per product until it is restocked)",
}


@dataclass
class Alert:
    kind: str
    subject: str
    text: str
    path: str  # inside the portal, after /portal/<slug>


def wants(u: PortalUser, kind: str) -> bool:
    return bool((u.alerts or {}).get(kind, True))


async def _describe(
    session: AsyncSession, t: uuid.UUID, e: OutboxEvent, company: str
) -> tuple[uuid.UUID, Alert] | None:
    """(customer the event is about, the alert) or None when portal users aren't told."""
    from app.modules.bookings.models import BookingRequest
    from app.modules.returns.models import ReturnRequest
    from app.modules.shipments.models import Shipment

    p = e.payload or {}

    async def shipment(key: str) -> Shipment | None:
        try:
            sid = uuid.UUID(key)
        except ValueError:
            return None
        s = await session.get(Shipment, sid)
        return s if s is not None and s.tenant_id == t else None

    if e.topic == "shipment.status_changed" and p.get("to") in ("delivered", "failed"):
        s = await shipment(e.key)
        if s is None:
            return None
        ref = f" (your reference {s.customer_reference})" if s.customer_reference else ""
        if p["to"] == "delivered":
            return s.customer_id, Alert(
                "delivered",
                f"Delivered: {s.number}",
                f"{s.number}{ref} was delivered to {s.destination_name}, {s.destination_city}.",
                f"/shipments/{s.id}",
            )
        return s.customer_id, Alert(
            "problems",
            f"Delivery failed: {s.number}",
            f"The delivery of {s.number}{ref} to {s.destination_name} didn't go through. "
            f"{company} is arranging what happens next.",
            f"/shipments/{s.id}",
        )
    if e.topic == "shipment.temperature_excursion":
        s = await shipment(e.key)
        if s is None:
            return None
        word = "above" if p.get("direction") == "high" else "below"
        return s.customer_id, Alert(
            "problems",
            f"Temperature out of range: {s.number}",
            f"A sensor with {s.number} read {p.get('temperature_c', '?')} °C, {word} the "
            f"{p.get('limit_c', '?')} °C limit. {company} has been alerted.",
            f"/shipments/{s.id}",
        )
    if e.topic == "device.offline":
        s = await shipment(str(p.get("shipment_id", "")))
        if s is None:
            return None
        return s.customer_id, Alert(
            "problems",
            f"Sensor not reporting: {s.number}",
            f"The temperature sensor with {s.number} hasn't sent a reading for "
            f"{p.get('minutes', '?')} minutes. {company} has been alerted and is checking it.",
            f"/shipments/{s.id}",
        )
    if e.topic in ("booking.booked", "booking.declined"):
        try:
            r = await session.get(BookingRequest, uuid.UUID(e.key))
        except ValueError:
            return None
        if r is None or r.tenant_id != t:
            return None
        if e.topic == "booking.booked":
            return r.customer_id, Alert(
                "requests",
                f"Booked: {r.number} is shipment {p.get('shipment', '')}",
                f"{company} booked your request {r.number} as shipment {p.get('shipment', '')}.",
                f"/shipments/{r.shipment_id}" if r.shipment_id else "?tab=requests",
            )
        return r.customer_id, Alert(
            "requests",
            f"Not booked: {r.number}",
            f"{company} couldn't book your request {r.number}: {r.decision_note}",
            "?tab=requests",
        )
    if e.topic in ("return.approved", "return.rejected"):
        try:
            rr = await session.get(ReturnRequest, uuid.UUID(e.key))
        except ValueError:
            return None
        if rr is None or rr.tenant_id != t or rr.requested_by != "customer":
            return None
        s = await shipment(str(rr.shipment_id))
        if s is None:
            return None
        if e.topic == "return.approved":
            return s.customer_id, Alert(
                "requests",
                f"Return approved: {rr.number}",
                f"{company} approved return {rr.number} for {s.number}. The return label "
                "follows by email once it's created.",
                f"/shipments/{s.id}",
            )
        note = f": {rr.decision_note}" if rr.decision_note else "."
        return s.customer_id, Alert(
            "requests",
            f"Return not approved: {rr.number}",
            f"{company} didn't approve return {rr.number} for {s.number}{note}",
            f"/shipments/{s.id}",
        )
    return None


async def _recipients(
    control: AsyncSession, t: uuid.UUID, customer_ids: set[uuid.UUID]
) -> dict[uuid.UUID, list[PortalUser]]:
    out: dict[uuid.UUID, list[PortalUser]] = {}
    for u in await control.scalars(
        select(PortalUser).where(
            PortalUser.tenant_id == t,
            PortalUser.customer_id.in_(customer_ids),
            PortalUser.is_active.is_(True),
            PortalUser.password_hash != "",
        )
    ):
        out.setdefault(u.customer_id, []).append(u)
    return out


def _message(u: PortalUser, a: Alert, slug: str, brand) -> EmailMessage:
    base = get_settings().web_base_url.rstrip("/")
    link = f"{base}/portal/{slug}{a.path}"  # path is "/shipments/..." or "?tab=..."
    return EmailMessage(
        to=u.email,
        subject=a.subject,
        text=(
            f"{a.text}\n\nSee it in the customer portal: {link}\n\n"
            f"Choose which alerts you get: {base}/portal/{slug}/alerts"
        ),
        link=link,
        action_label="Open in the portal",
        from_name=brand.name,
        reply_to=brand.email,
    )


async def deliver(
    session: AsyncSession,
    control: AsyncSession,
    t: uuid.UUID,
    events: list[OutboxEvent],
    sender: EmailSender | None = None,
) -> int:
    """Emails portal users about these events. Returns how many emails went out."""
    from app.modules.workspace.service import brand as brand_of

    org = await control.get(Organization, t)
    if org is None:
        return 0
    b = await brand_of(session, t, org.name)
    found = [x for e in events if (x := await _describe(session, t, e, b.name)) is not None]
    if not found:
        return 0
    people = await _recipients(control, t, {cid for cid, _ in found})
    sender = sender or get_email_sender()
    sent = 0
    for cid, alert in found:
        for u in people.get(cid, []):
            if not wants(u, alert.kind):
                continue
            try:
                await sender.send(_message(u, alert, org.slug, b))
                sent += 1
            except Exception:  # one bad address must not stop the rest
                log.exception("portal alert to %s failed", u.email)
    return sent


async def low_stock(
    session: AsyncSession, control: AsyncSession, t: uuid.UUID, sender: EmailSender | None = None
) -> int:
    """Tells portal users about products that newly ran low; remembers what it said."""
    from app.modules.warehouse import service as wh
    from app.modules.warehouse.models import Product
    from app.modules.workspace.service import brand as brand_of

    users = [
        u
        for u in await control.scalars(
            select(PortalUser).where(
                PortalUser.tenant_id == t,
                PortalUser.is_active.is_(True),
                PortalUser.password_hash != "",
            )
        )
        if wants(u, "low_stock")
    ]
    if not users:
        return 0
    org = await control.get(Organization, t)
    if org is None:
        return 0
    b = await brand_of(session, t, org.name)
    products = list(
        await session.scalars(
            select(Product).where(
                Product.tenant_id == t,
                Product.is_active.is_(True),
                Product.customer_id.in_({u.customer_id for u in users}),
            )
        )
    )
    levels = await wh.stock_for(session, t, products)
    low: dict[uuid.UUID, list[Product]] = {}
    for p in products:
        if wh.low_stock(p, levels[p.id]):
            low.setdefault(p.customer_id, []).append(p)
    sender = sender or get_email_sender()
    sent = 0
    for u in users:
        now_low = low.get(u.customer_id, [])
        fresh = [p for p in now_low if p.sku not in (u.low_stock_sent or [])]
        u.low_stock_sent = sorted(p.sku for p in now_low)  # recovered ones drop off
        if not fresh:
            continue
        lines = "\n".join(
            f"- {p.sku} {p.name}: {levels[p.id].available} available (alert at {p.low_stock_at})"
            for p in fresh[:30]
        )
        more = f"\n…and {len(fresh) - 30} more" if len(fresh) > 30 else ""
        n = len(fresh)
        alert = Alert(
            "low_stock",
            f"{n} product{'s' if n != 1 else ''} running low",
            f"These are at or below their low-stock level in {b.name}'s warehouse:\n\n"
            f"{lines}{more}",
            "?tab=stock&view=low",
        )
        try:
            await sender.send(_message(u, alert, org.slug, b))
            sent += 1
        except Exception:
            log.exception("low-stock alert to %s failed", u.email)
    await control.commit()
    return sent
