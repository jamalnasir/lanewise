"""Customer on-time history and the weekly on-time report email.

On time means what it means everywhere else in Lanewise: a delivered shipment with no delay,
bucketed by the day its delivery window opened (see insights' analytics).
"""

import logging
import uuid
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.email import EmailMessage, get_email_sender
from app.core.errors import DomainError
from app.core.outbox import record_event
from app.modules.crm.models import Customer
from app.modules.crm.schemas import CustomerOnTimeBucket, CustomerOnTimeOut, CustomerWeeklyReportOut
from app.modules.crm.service import primary_contact
from app.modules.shipments.models import Shipment, ShipmentStatus

log = logging.getLogger(__name__)

REPORT_WEEKDAY = 0  # Monday
REPORT_HOUR = 8


async def _delivered(
    session: AsyncSession, tenant_id: uuid.UUID, customer_id: uuid.UUID, since: datetime
) -> list[Shipment]:
    return list(
        await session.scalars(
            select(Shipment)
            .where(
                Shipment.tenant_id == tenant_id,
                Shipment.customer_id == customer_id,
                Shipment.status == ShipmentStatus.DELIVERED,
                Shipment.delivery_window_start >= since,
            )
            .order_by(Shipment.delivery_window_start)
        )
    )


async def on_time_series(
    session: AsyncSession, tenant_id: uuid.UUID, customer_id: uuid.UUID, days: int, today: date
) -> CustomerOnTimeOut:
    """Daily buckets for 30 days; weekly (Monday-start) buckets for longer ranges."""
    start = today - timedelta(days=days - 1)
    weekly = days > 31
    first = start - timedelta(days=start.weekday()) if weekly else start
    step = 7 if weekly else 1
    buckets: dict[date, CustomerOnTimeBucket] = {}
    d = first
    while d <= today:
        buckets[d] = CustomerOnTimeBucket(start=d, delivered=0, on_time=0)
        d += timedelta(days=step)
    since = datetime.combine(start, datetime.min.time(), tzinfo=UTC)
    for s in await _delivered(session, tenant_id, customer_id, since):
        day = s.delivery_window_start.date()
        if day > today:
            continue
        key = day - timedelta(days=day.weekday()) if weekly else day
        b = buckets.get(key)
        if b:
            b.delivered += 1
            b.on_time += int(s.delay_minutes == 0)
    items = list(buckets.values())
    return CustomerOnTimeOut(
        days=days,
        bucket="week" if weekly else "day",
        buckets=items,
        delivered=sum(b.delivered for b in items),
        on_time=sum(b.on_time for b in items),
    )


def _report_text(customer: Customer, sender: str, rows: list[Shipment], now: datetime) -> str:
    delivered = len(rows)
    late = [s for s in rows if s.delay_minutes > 0]
    on_time = delivered - len(late)
    start = (now - timedelta(days=7)).date()
    lines = [
        f"Hello {customer.name} team,",
        "",
        f"Here is your on-time summary for {start:%b} {start.day} – {now:%b} {now.day}.",
        "",
        f"Delivered: {delivered}",
    ]
    if delivered:
        lines.append(f"On time: {on_time} of {delivered} ({on_time / delivered:.0%})")
    else:
        lines.append("No deliveries in the last 7 days.")
    if late:
        lines += ["", "Late loads:"]
        lines += [f"  {s.number} · {s.delay_minutes} min late" for s in late]
    lines += ["", f"— {sender}"]
    return "\n".join(lines)


async def send_report(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    customer: Customer,
    company: str,
    now: datetime | None = None,
) -> CustomerWeeklyReportOut:
    """Emails the last 7 days' on-time report to the customer's primary contact."""
    from app.modules.workspace.service import customer_identity

    now = now or utcnow()
    contact = primary_contact(customer)
    if contact is None or not contact.email:
        raise DomainError(f"{customer.name} has no primary contact with an email address")
    rows = await _delivered(session, tenant_id, customer.id, now - timedelta(days=7))
    rows = [s for s in rows if s.delivery_window_start <= now]
    sender, reply_to = await customer_identity(session, tenant_id, company)
    subject = f"{customer.name} · weekly on-time report"
    text = _report_text(customer, sender, rows, now)
    await get_email_sender().send(
        EmailMessage(
            to=contact.email, subject=subject, text=text, from_name=sender, reply_to=reply_to
        )
    )
    await _log_outbound(session, tenant_id, customer, contact, subject, text)
    record_event(
        session,
        tenant_id,
        "customer.report_sent",
        str(customer.id),
        {"to": contact.email, "delivered": len(rows)},
    )
    return CustomerWeeklyReportOut(
        to=contact.email,
        delivered=len(rows),
        on_time=sum(1 for s in rows if s.delay_minutes == 0),
        late=[s.number for s in rows if s.delay_minutes > 0],
    )


async def _log_outbound(session, tenant_id, customer, contact, subject: str, text: str) -> None:
    """Puts the report in the customer's inbox thread."""
    from app.modules.inbox.service import log_outbound_email  # local: inbox imports crm models

    await log_outbound_email(
        session,
        tenant_id,
        customer_id=customer.id,
        contact_id=contact.id,
        to=contact.email,
        name=contact.name,
        subject=subject,
        body=text,
        author="Weekly on-time report",
        author_kind="system",
    )


async def send_weekly_reports(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    company: str,
    now: datetime | None = None,
) -> int:
    """Mondays from 8:00 company time: one report per opted-in customer, once per week."""
    from app.modules.workspace.notify import company_zone
    from app.modules.workspace.service import get_profile

    now = now or utcnow()
    local = now.astimezone(company_zone(await get_profile(session, tenant_id)))
    if local.weekday() != REPORT_WEEKDAY or local.hour < REPORT_HOUR:
        await session.commit()
        return 0
    customers = await session.scalars(
        select(Customer).where(Customer.tenant_id == tenant_id, Customer.weekly_report.is_(True))
    )
    sent = 0
    for customer in list(customers):
        if customer.weekly_report_sent_on == local.date():
            continue
        contact = primary_contact(customer)
        if contact is None or not contact.email:
            continue
        customer.weekly_report_sent_on = local.date()
        await session.commit()  # claim it first: a mail failure must not send it twice
        try:
            await send_report(session, tenant_id, customer, company, now)
            sent += 1
        except Exception:  # one customer's failure must not stop the others
            log.exception("weekly report failed for customer %s", customer.id)
        await session.commit()
    return sent
