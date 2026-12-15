"""Communication: threads with customers, drivers and the team.

Emails really go out (app.core.email, under the company's customer sender name). SMS has no
provider yet, so it is refused. Internal notes never leave Lanewise.

Other modules use three functions here: `last_interactions`, `open_counts` and
`log_outbound_email` (which the AI customer agent and the CRM email endpoint call when they
send an email, so it shows up in the right customer thread).
"""

import json
import re
import uuid
from dataclasses import dataclass
from datetime import datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import func, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.email import EmailMessage, get_email_sender
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.modules.ai import agents, providers
from app.modules.ai.models import AgentSuggestion, Engine, SuggestionStatus
from app.modules.ai.providers import LLMError
from app.modules.crm.models import Contact, Customer
from app.modules.fleet.models import Driver
from app.modules.inbox.models import (
    AuthorKind,
    Channel,
    Conversation,
    ConversationKind,
    ConversationStatus,
    Direction,
    Message,
    MessageStatus,
    MessageTemplate,
)
from app.modules.shipments.models import Shipment
from app.modules.shipments.models import ShipmentStatus as S
from app.modules.tracking.share import share_url
from app.modules.workspace.service import customer_identity, get_profile

MOVING = (S.PICKED_UP, S.IN_TRANSIT, S.OUT_FOR_DELIVERY)
TOKENS = ("first name", "shipment", "eta", "window", "link", "driver")
_TOKEN_RE = re.compile(r"\{(" + "|".join(TOKENS) + r")\}")
TONES = ("professional", "concise", "reassuring")


class SmsNotConnected(DomainError):
    status_code = 400
    code = "sms_not_connected"

    def __init__(self) -> None:
        super().__init__(
            "SMS isn't connected yet. Send this by email, or call the number on the thread."
        )


class SendFailed(DomainError):
    status_code = 502
    code = "send_failed"


# ---------------------------------------------------------------- context and formatting


@dataclass
class Context:
    customer: Customer | None = None
    contact: Contact | None = None
    driver: Driver | None = None
    shipment: Shipment | None = None


async def _get(session: AsyncSession, model, t: uuid.UUID, id_: uuid.UUID | None, what: str):
    if id_ is None:
        return None
    row = await session.scalar(select(model).where(model.tenant_id == t, model.id == id_))
    if row is None:
        raise NotFound(f"{what} not found")
    return row


async def _get_or_none(session: AsyncSession, model, t: uuid.UUID, id_: uuid.UUID | None):
    if id_ is None:
        return None
    return await session.scalar(select(model).where(model.tenant_id == t, model.id == id_))


async def load_context(session: AsyncSession, t: uuid.UUID, c: Conversation) -> Context:
    return Context(
        customer=await _get_or_none(session, Customer, t, c.customer_id),
        contact=await _get_or_none(session, Contact, t, c.contact_id),
        driver=await _get_or_none(session, Driver, t, c.driver_id),
        shipment=await _get_or_none(session, Shipment, t, c.shipment_id),
    )


async def company_zone(session: AsyncSession, t: uuid.UUID) -> ZoneInfo:
    profile = await get_profile(session, t)
    try:
        return ZoneInfo(profile.time_zone or "UTC")
    except (ZoneInfoNotFoundError, ValueError, OSError):
        return ZoneInfo("UTC")


def _clock(dt: datetime, tz: ZoneInfo) -> str:
    return dt.astimezone(tz).strftime("%I:%M %p").lstrip("0")


def _day_prefix(dt: datetime, tz: ZoneInfo) -> str:
    local, today = dt.astimezone(tz).date(), utcnow().astimezone(tz).date()
    if local == today:
        return ""
    if (local - today).days == 1:
        return "tomorrow "
    return dt.astimezone(tz).strftime("%a %b ") + str(local.day) + " "


def fmt_eta(dt: datetime, tz: ZoneInfo) -> str:
    return f"{_day_prefix(dt, tz)}{_clock(dt, tz)}"


def fmt_window(start: datetime, end: datetime, tz: ZoneInfo) -> str:
    return f"{_day_prefix(start, tz)}{_clock(start, tz)}–{_clock(end, tz)}"


def first_name(name: str) -> str:
    return name.split(" ")[0] if name.strip() else ""


def tracking_link(carrier: str, number: str) -> str:
    """The carrier's public tracking page, for real carriers only (as on the shipment page)."""
    if not number:
        return ""
    links = {
        "ups": "https://www.ups.com/track?tracknum={}",
        "fedex": "https://www.fedex.com/fedextrack/?trknbr={}",
        "usps": "https://tools.usps.com/go/TrackConfirmAction?tLabels={}",
        "dhl": "https://www.dhl.com/us-en/home/tracking/tracking-express.html?submit=1&tracking-id={}",
    }
    return links[carrier].format(number) if carrier in links else ""


def public_link(s: Shipment) -> str:
    """Our own public ETA page, when the carrier has none (drafts and cancelled loads: none)."""
    if s.status in (S.DRAFT, S.CANCELLED):
        return ""
    return share_url(s.tenant_id, s.id)


def token_values(ctx: Context, tz: ZoneInfo) -> dict[str, str]:
    s = ctx.shipment
    person = ctx.contact.name if ctx.contact else ctx.driver.name if ctx.driver else ""
    return {
        "first name": first_name(person),
        "shipment": s.number if s else "",
        "eta": fmt_eta(s.eta, tz) if s and s.eta else "",
        "window": fmt_window(s.delivery_window_start, s.delivery_window_end, tz) if s else "",
        "link": (tracking_link(s.carrier, s.tracking_number) or public_link(s)) if s else "",
        "driver": (s.driver_name if s and s.driver_name else ctx.driver.name if ctx.driver else ""),
    }


def fill(text: str, values: dict[str, str]) -> tuple[str, list[str]]:
    """Replaces the tokens it has a real value for; unknown ones stay visible as {token}."""
    missing: list[str] = []

    def sub(m: re.Match[str]) -> str:
        value = values.get(m.group(1), "")
        if not value and m.group(1) not in missing:
            missing.append(m.group(1))
        return value or m.group(0)

    return _TOKEN_RE.sub(sub, text), missing


def _preview(text: str, note: bool = False) -> str:
    one = " ".join(text.split())
    return (("Note: " if note else "") + one)[:300]


# ---------------------------------------------------------------- reading


async def list_conversations(
    session: AsyncSession,
    t: uuid.UUID,
    *,
    kind: str | None,
    q: str,
    status: str,
    unread: bool | None,
    limit: int,
    offset: int,
    customer_id: uuid.UUID | None = None,
    driver_id: uuid.UUID | None = None,
) -> tuple[list[Conversation], int]:
    stmt = select(Conversation).where(Conversation.tenant_id == t)
    if customer_id:
        stmt = stmt.where(Conversation.customer_id == customer_id)
    if driver_id:
        stmt = stmt.where(Conversation.driver_id == driver_id)
    if kind:
        stmt = stmt.where(Conversation.kind == kind)
    if status != "all":
        stmt = stmt.where(Conversation.status == status)
    if unread is not None:
        stmt = stmt.where(Conversation.unread.is_(unread))
    if q.strip():
        like = f"%{q.strip().lower()}%"
        names = select(Customer.id).where(
            Customer.tenant_id == t, func.lower(Customer.name).like(like)
        )
        stmt = stmt.where(
            or_(
                func.lower(Conversation.name).like(like),
                func.lower(Conversation.subject).like(like),
                func.lower(Conversation.last_preview).like(like),
                Conversation.customer_id.in_(names),
            )
        )
    total = await session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = await session.scalars(
        stmt.order_by(Conversation.last_message_at.desc()).limit(limit).offset(offset)
    )
    return list(rows), total


async def get_conversation(session: AsyncSession, t: uuid.UUID, cid: uuid.UUID) -> Conversation:
    return await _get(session, Conversation, t, cid, "Conversation")


async def messages_of(session: AsyncSession, t: uuid.UUID, cid: uuid.UUID) -> list[Message]:
    return list(
        await session.scalars(
            select(Message)
            .where(Message.tenant_id == t, Message.conversation_id == cid)
            .order_by(Message.sent_at, Message.created_at)
        )
    )


async def open_counts(session: AsyncSession, tenant_id: uuid.UUID) -> dict[str, int]:
    """Open (not archived) threads per tab, unread threads, and pending AI email drafts."""
    out = {"customers": 0, "drivers": 0, "internal": 0, "ai_drafts": 0, "unread": 0}
    tab = {"customer": "customers", "driver": "drivers", "internal": "internal"}
    rows = await session.execute(
        select(Conversation.kind, Conversation.unread, func.count())
        .where(Conversation.tenant_id == tenant_id, Conversation.status == "open")
        .group_by(Conversation.kind, Conversation.unread)
    )
    for kind, is_unread, n in rows:
        if kind in tab:
            out[tab[kind]] += n
        if is_unread:
            out["unread"] += n
    out["ai_drafts"] = (
        await session.scalar(
            select(func.count())
            .select_from(AgentSuggestion)
            .where(
                AgentSuggestion.tenant_id == tenant_id,
                AgentSuggestion.status == SuggestionStatus.OPEN,
                AgentSuggestion.kind.in_(("email_customer", "cold_chain_email", "reply_message")),
            )
        )
        or 0
    )
    return out


async def open_threads_by_customer(
    session: AsyncSession, t: uuid.UUID, ids: set[uuid.UUID]
) -> dict[uuid.UUID, int]:
    if not ids:
        return {}
    rows = await session.execute(
        select(Conversation.customer_id, func.count())
        .where(
            Conversation.tenant_id == t,
            Conversation.customer_id.in_(ids),
            Conversation.status == "open",
        )
        .group_by(Conversation.customer_id)
    )
    return {cid: n for cid, n in rows}


async def last_interactions(
    session: AsyncSession, tenant_id: uuid.UUID, customer_ids
) -> dict[uuid.UUID, tuple[datetime, str]]:
    """When each customer was last written to or heard from, and on which channel."""
    ids = set(customer_ids)
    if not ids:
        return {}
    rows = await session.execute(
        select(Conversation.customer_id, Conversation.last_message_at, Conversation.channel)
        .where(
            Conversation.tenant_id == tenant_id,
            Conversation.customer_id.in_(ids),
            Conversation.kind == "customer",
        )
        .order_by(Conversation.last_message_at.desc())
    )
    out: dict[uuid.UUID, tuple[datetime, str]] = {}
    for cid, at, channel in rows:
        out.setdefault(cid, (at, channel))
    return out


# ---------------------------------------------------------------- writing


def _touch(c: Conversation, m: Message) -> None:
    c.last_message_at = m.sent_at
    c.last_preview = _preview(m.body, note=m.direction == Direction.NOTE)
    c.status = ConversationStatus.OPEN


async def _send_email(
    session: AsyncSession, t: uuid.UUID, company: str, to: str, subject: str, text: str
) -> None:
    from_name, reply_to = await customer_identity(session, t, company)
    await get_email_sender().send(
        EmailMessage(to=to, subject=subject, text=text, from_name=from_name, reply_to=reply_to)
    )


async def _deliver(
    session: AsyncSession,
    t: uuid.UUID,
    c: Conversation,
    m: Message,
    company: str,
) -> None:
    """Sends an outbound email message. A failure is kept on the thread and raised."""
    try:
        await _send_email(session, t, company, m.to_address, m.subject, m.body)
    except Exception as exc:  # SMTP errors of every kind
        m.status = MessageStatus.FAILED
        m.error = str(exc)[:300]
        _touch(c, m)
        await session.commit()
        raise SendFailed(f"The email to {m.to_address} couldn't be sent: {m.error}") from exc
    record_event(
        session,
        t,
        "message.sent",
        str(m.id),
        {"conversation": str(c.id), "channel": m.channel, "to": m.to_address},
    )


async def _use_template(session: AsyncSession, t: uuid.UUID, template_id: uuid.UUID | None):
    if template_id is None:
        return
    tpl = await _get_or_none(session, MessageTemplate, t, template_id)
    if tpl is not None:
        tpl.use_count += 1


async def create_conversation(
    session: AsyncSession,
    t: uuid.UUID,
    *,
    kind: str,
    contact_id: uuid.UUID | None,
    driver_id: uuid.UUID | None,
    shipment_id: uuid.UUID | None,
    channel: str,
    subject: str,
    body: str,
    template_id: uuid.UUID | None,
    author: str,
    company: str,
) -> Conversation:
    """New message: to a customer contact, a driver, or an internal note for the team."""
    ctx = Context()
    if kind == ConversationKind.CUSTOMER:
        ctx.contact = await _get(session, Contact, t, contact_id, "Contact")
        if ctx.contact is None:
            raise DomainError("Choose who to write to")
        ctx.customer = await _get(session, Customer, t, ctx.contact.customer_id, "Customer")
        to, name = ctx.contact.email, ctx.contact.name
    elif kind == ConversationKind.DRIVER:
        ctx.driver = await _get(session, Driver, t, driver_id, "Driver")
        if ctx.driver is None:
            raise DomainError("Choose a driver")
        to, name = ctx.driver.email, ctx.driver.name
    else:
        channel, to, name = Channel.NOTE, "", "Team"
    if channel == Channel.SMS:
        raise SmsNotConnected()
    ctx.shipment = await _get(session, Shipment, t, shipment_id, "Shipment")
    if ctx.shipment and ctx.customer and ctx.shipment.customer_id != ctx.customer.id:
        raise DomainError(f"{ctx.shipment.number} isn't a {ctx.customer.name} shipment")
    if channel == Channel.EMAIL and not to:
        raise DomainError(f"{name} has no email address")
    subject = subject.strip() or (
        f"About {ctx.shipment.number}" if ctx.shipment else f"Message from {company}"
    )
    c = Conversation(
        tenant_id=t,
        kind=kind,
        customer_id=ctx.customer.id if ctx.customer else None,
        contact_id=ctx.contact.id if ctx.contact else None,
        driver_id=ctx.driver.id if ctx.driver else None,
        shipment_id=ctx.shipment.id if ctx.shipment else None,
        name=name,
        subject=subject[:200],
        channel=channel,
        unread=False,
    )
    session.add(c)
    await session.flush()
    m = Message(
        tenant_id=t,
        conversation_id=c.id,
        direction=Direction.NOTE if channel == Channel.NOTE else Direction.OUT,
        channel=channel,
        author_name=author,
        author_kind=AuthorKind.PERSON,
        to_address=to,
        subject=c.subject,
        body=body.strip(),
        sent_at=utcnow(),
    )
    session.add(m)
    await session.flush()
    _touch(c, m)
    record_event(session, t, "conversation.created", str(c.id), {"kind": kind, "channel": channel})
    if channel == Channel.EMAIL:
        await _deliver(session, t, c, m, company)
    await _use_template(session, t, template_id)
    await session.commit()
    return c


async def reply(
    session: AsyncSession,
    t: uuid.UUID,
    c: Conversation,
    *,
    body: str,
    subject: str,
    template_id: uuid.UUID | None,
    author: str,
    company: str,
) -> Message:
    if c.kind == ConversationKind.INTERNAL:
        return await add_note(session, t, c, body=body, author=author)
    if c.channel == Channel.SMS:
        raise SmsNotConnected()
    ctx = await load_context(session, t, c)
    person = ctx.contact or ctx.driver
    if person is None:
        raise DomainError("This thread's contact no longer exists")
    if not person.email:
        raise DomainError(f"{person.name} has no email address")
    base = c.subject or "Your shipment"
    m = Message(
        tenant_id=t,
        conversation_id=c.id,
        direction=Direction.OUT,
        channel=Channel.EMAIL,
        author_name=author,
        author_kind=AuthorKind.PERSON,
        to_address=person.email,
        subject=(subject.strip() or (base if base.lower().startswith("re:") else f"Re: {base}"))[
            :200
        ],
        body=body.strip(),
        sent_at=utcnow(),
    )
    session.add(m)
    await session.flush()
    _touch(c, m)
    c.unread = False
    await _deliver(session, t, c, m, company)
    await _use_template(session, t, template_id)
    await session.commit()
    return m


async def add_note(
    session: AsyncSession, t: uuid.UUID, c: Conversation, *, body: str, author: str
) -> Message:
    m = Message(
        tenant_id=t,
        conversation_id=c.id,
        direction=Direction.NOTE,
        channel=Channel.NOTE,
        author_name=author,
        author_kind=AuthorKind.PERSON,
        body=body.strip(),
        sent_at=utcnow(),
    )
    session.add(m)
    await session.flush()
    _touch(c, m)
    record_event(session, t, "message.noted", str(m.id), {"conversation": str(c.id)})
    await session.commit()
    return m


async def update_conversation(
    session: AsyncSession,
    t: uuid.UUID,
    c: Conversation,
    *,
    unread: bool | None,
    status: str | None,
) -> Conversation:
    if unread is not None:
        c.unread = unread
    if status is not None and status != c.status:
        c.status = ConversationStatus(status)
        topic = "conversation.archived" if status == "archived" else "conversation.unarchived"
        record_event(session, t, topic, str(c.id), {"name": c.name, "subject": c.subject})
    await session.commit()
    return c


async def log_outbound_email(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    *,
    customer_id: uuid.UUID | None = None,
    contact_id: uuid.UUID | None = None,
    driver_id: uuid.UUID | None = None,
    shipment_id: uuid.UUID | None = None,
    to: str,
    name: str,
    subject: str,
    body: str,
    author: str,
    author_kind: str = "person",
    approved_by: str = "",
) -> None:
    """Records an email that was already sent elsewhere in the right thread (found or created).
    Doesn't commit: the caller's transaction does."""
    kind = ConversationKind.DRIVER if driver_id and not customer_id else ConversationKind.CUSTOMER
    stmt = select(Conversation).where(
        Conversation.tenant_id == tenant_id,
        Conversation.kind == kind,
        Conversation.channel == Channel.EMAIL,
    )
    if kind == ConversationKind.DRIVER:
        stmt = stmt.where(Conversation.driver_id == driver_id)
    else:
        stmt = stmt.where(Conversation.customer_id == customer_id)
        if contact_id:
            stmt = stmt.where(Conversation.contact_id == contact_id)
    candidates = list(await session.scalars(stmt.order_by(Conversation.last_message_at.desc())))
    c = next((x for x in candidates if shipment_id and x.shipment_id == shipment_id), None)
    if c is None and not shipment_id:
        c = next((x for x in candidates if x.status == ConversationStatus.OPEN), None)
    if c is None:
        c = Conversation(
            tenant_id=tenant_id,
            kind=kind,
            customer_id=customer_id,
            contact_id=contact_id,
            driver_id=driver_id,
            shipment_id=shipment_id,
            name=name,
            subject=subject[:200],
            channel=Channel.EMAIL,
            unread=False,
        )
        session.add(c)
        await session.flush()
    m = Message(
        tenant_id=tenant_id,
        conversation_id=c.id,
        direction=Direction.OUT,
        channel=Channel.EMAIL,
        author_name=author[:120],
        author_kind=author_kind,
        approved_by=approved_by[:120],
        to_address=to,
        subject=subject[:200],
        body=body,
        sent_at=utcnow(),
    )
    session.add(m)
    await session.flush()
    _touch(c, m)


# ---------------------------------------------------------------- templates


async def list_templates(session: AsyncSession, t: uuid.UUID) -> list[MessageTemplate]:
    return list(
        await session.scalars(
            select(MessageTemplate)
            .where(MessageTemplate.tenant_id == t)
            .order_by(MessageTemplate.use_count.desc(), MessageTemplate.name)
        )
    )


async def save_template(
    session: AsyncSession,
    t: uuid.UUID,
    template_id: uuid.UUID | None,
    *,
    name: str,
    channel: str,
    subject: str,
    body: str,
    auto_send: bool,
) -> MessageTemplate:
    name = name.strip()
    clash = await session.scalar(
        select(MessageTemplate.id).where(
            MessageTemplate.tenant_id == t,
            func.lower(MessageTemplate.name) == name.lower(),
            MessageTemplate.id != template_id if template_id else true(),
        )
    )
    if clash:
        raise DomainError(f"There's already a template called {name}")
    tpl = await _get(session, MessageTemplate, t, template_id, "Template")
    if tpl is None:
        tpl = MessageTemplate(tenant_id=t, use_count=0)
        session.add(tpl)
    tpl.name, tpl.channel, tpl.auto_send = name, channel, auto_send
    tpl.subject = subject.strip() if channel == Channel.EMAIL else ""
    tpl.body = body.strip()
    await session.flush()
    record_event(
        session, t, "template.saved", str(tpl.id), {"name": tpl.name, "channel": tpl.channel}
    )
    await session.commit()
    return tpl


async def delete_template(session: AsyncSession, t: uuid.UUID, template_id: uuid.UUID) -> None:
    tpl = await _get(session, MessageTemplate, t, template_id, "Template")
    record_event(session, t, "template.deleted", str(tpl.id), {"name": tpl.name})
    await session.delete(tpl)
    await session.commit()


@dataclass
class Rendered:
    subject: str
    body: str
    missing: list[str]
    shipment_number: str
    recipient: str = ""


async def render(
    session: AsyncSession,
    t: uuid.UUID,
    *,
    subject: str,
    body: str,
    conversation_id: uuid.UUID | None = None,
    shipment_id: uuid.UUID | None = None,
    contact_id: uuid.UUID | None = None,
    driver_id: uuid.UUID | None = None,
    sample: bool = False,
) -> Rendered:
    """Fills the tokens from real data. With nothing to go on and `sample`, uses the most
    recent active shipment (the template editor's live preview)."""
    if conversation_id:
        ctx = await load_context(session, t, await get_conversation(session, t, conversation_id))
    else:
        ctx = Context()
    if shipment_id:
        ctx.shipment = await _get(session, Shipment, t, shipment_id, "Shipment")
    if contact_id:
        ctx.contact = await _get(session, Contact, t, contact_id, "Contact")
    if driver_id:
        ctx.driver = await _get(session, Driver, t, driver_id, "Driver")
    if ctx.shipment is None and sample and not conversation_id:
        ctx.shipment = await session.scalar(
            select(Shipment)
            .where(Shipment.tenant_id == t, Shipment.status.in_(MOVING))
            .order_by(Shipment.pickup_window_start.desc())
            .limit(1)
        ) or await session.scalar(
            select(Shipment)
            .where(Shipment.tenant_id == t)
            .order_by(Shipment.created_at.desc())
            .limit(1)
        )
    if ctx.shipment and ctx.contact is None and ctx.driver is None:
        contacts = list(
            await session.scalars(
                select(Contact).where(
                    Contact.tenant_id == t, Contact.customer_id == ctx.shipment.customer_id
                )
            )
        )
        ctx.contact = next((c for c in contacts if c.is_primary), None) or (
            contacts[0] if contacts else None
        )
    values = token_values(ctx, await company_zone(session, t))
    subj, m1 = fill(subject, values)
    text, m2 = fill(body, values)
    # Who the preview is addressed to: "Laura Bennett, Harborline Retail" or the driver.
    recipient = ""
    if ctx.contact is not None:
        company = await session.scalar(
            select(Customer.name).where(
                Customer.tenant_id == t, Customer.id == ctx.contact.customer_id
            )
        )
        recipient = ", ".join(x for x in (ctx.contact.name, company or "") if x)
    elif ctx.driver is not None:
        recipient = f"{ctx.driver.name}, driver"
    return Rendered(
        subj,
        text,
        list(dict.fromkeys(m1 + m2)),
        ctx.shipment.number if ctx.shipment else "",
        recipient,
    )


# ---------------------------------------------------------------- AI drafts


@dataclass
class Draft:
    text: str
    engine: str  # llm | rules | rules_fallback
    model: str = ""
    note: str = ""


def _status_sentence(s: Shipment, tz: ZoneInfo) -> str:
    dest = (
        f"{s.destination_name} in {s.destination_city}"
        if s.destination_name
        else (s.destination_city)
    )
    reason = f" ({s.status_note.lower()})" if s.status_note else ""
    if s.status == S.DELIVERED:
        return f"{s.number} has been delivered to {dest}."
    if s.status == S.FAILED:
        return (
            f"We weren't able to complete the delivery of {s.number} to {dest}{reason}. "
            "We're arranging a redelivery and will confirm the new time."
        )
    if s.status == S.CANCELLED:
        return f"{s.number} has been cancelled."
    if s.status in MOVING and s.eta:
        late = (
            f" That's about {s.delay_minutes} minutes later than planned{reason}."
            if s.delay_minutes >= 15
            else ""
        )
        return f"{s.number} is on its way to {dest} and is expected at {fmt_eta(s.eta, tz)}.{late}"
    window = fmt_window(s.delivery_window_start, s.delivery_window_end, tz)
    return (
        f"{s.number} is scheduled to pick up in {s.origin_city} and deliver to {dest} "
        f"in the {window} window."
    )


def rules_draft(ctx: Context, tone: str, sender: str, tz: ZoneInfo, first: bool = False) -> str:
    """A reply (or, with `first`, a first message) from the shipment's real status and ETA."""
    person = ctx.contact.name if ctx.contact else ctx.driver.name if ctx.driver else ""
    hi = f"Hi {first_name(person)}," if person else "Hi,"
    if ctx.shipment:
        fact = _status_sentence(ctx.shipment, tz)
    elif first:
        fact = "I wanted to check in and see if there's anything you need from us."
    else:
        fact = "I'm looking into this and will get back to you shortly."
    if tone == "concise":
        return f"{hi} {fact}\n\n{sender}"
    if tone == "reassuring":
        if first:
            opener = "A quick update from us" + (
                f", we're keeping a close eye on {ctx.shipment.number}" if ctx.shipment else ""
            )
        else:
            watch = (
                f"we're keeping a close eye on {ctx.shipment.number}"
                if ctx.shipment
                else "we're on it"
            )
            opener = f"Thanks for checking in, {watch}"
        return (
            f"{hi}\n\n{opener}. {fact} We'll update you right away if anything changes.\n\n{sender}"
        )
    if first:
        opener = "A quick update on your shipment. " if ctx.shipment else ""
    else:
        opener = "Thank you for your message. "
    return (
        f"{hi}\n\n{opener}{fact}\n\nPlease let me know if you need anything else."
        f"\n\nBest regards,\n{sender}"
    )


DRAFT_SYSTEM = (
    "You draft replies for the dispatch team of {company}, a freight carrier. Use only the "
    "facts and thread you are given: never invent times, numbers, causes or promises. Plain "
    "text, no subject line, no markdown, under 110 words. Sign off as {sender}. Reply with "
    "the message text only."
)
TONE_HINT = {
    "professional": "Professional and courteous.",
    "concise": "Very short and to the point: two or three sentences.",
    "reassuring": "Warm and reassuring; acknowledge any concern before giving the facts.",
}


def _facts(ctx: Context, tz: ZoneInfo) -> dict:
    s = ctx.shipment
    facts: dict = {
        "writing_to": (ctx.contact.name if ctx.contact else ctx.driver.name if ctx.driver else ""),
        "their_company": ctx.customer.name if ctx.customer else "",
    }
    if s:
        facts["shipment"] = {
            "number": s.number,
            "customer_reference": s.customer_reference,
            "status": s.status,
            "from": f"{s.origin_city}, {s.origin_region}",
            "to": f"{s.destination_name}, {s.destination_city}",
            "delivery_window": fmt_window(s.delivery_window_start, s.delivery_window_end, tz),
            "eta": fmt_eta(s.eta, tz) if s.eta else None,
            "minutes_late": s.delay_minutes,
            "note": s.status_note,
            "driver": s.driver_name,
        }
    return facts


async def draft_reply(
    session: AsyncSession, t: uuid.UUID, c: Conversation, *, tone: str, company: str
) -> Draft:
    """A reply to review, grounded in the thread. Never sent automatically."""
    thread = [
        {
            "from": "us (internal note, don't quote)"
            if m.direction == Direction.NOTE
            else "us"
            if m.direction == Direction.OUT
            else c.name or "them",
            "text": m.body[:800],
        }
        for m in (await messages_of(session, t, c.id))[-10:]
        if m.direction != Direction.EVENT
    ]
    return await _draft(session, t, await load_context(session, t, c), thread, tone, company)


async def draft_new(
    session: AsyncSession,
    t: uuid.UUID,
    *,
    contact_id: uuid.UUID | None,
    driver_id: uuid.UUID | None,
    shipment_id: uuid.UUID | None,
    tone: str,
    company: str,
) -> Draft:
    """A first message (New message) to review. Never sent automatically."""
    ctx = Context(
        contact=await _get(session, Contact, t, contact_id, "Contact"),
        driver=await _get(session, Driver, t, driver_id, "Driver"),
        shipment=await _get(session, Shipment, t, shipment_id, "Shipment"),
    )
    if ctx.contact:
        ctx.customer = await _get_or_none(session, Customer, t, ctx.contact.customer_id)
    return await _draft(session, t, ctx, [], tone, company)


async def _draft(
    session: AsyncSession,
    t: uuid.UUID,
    ctx: Context,
    thread: list[dict],
    tone: str,
    company: str,
) -> Draft:
    tz = await company_zone(session, t)
    sender, _ = await customer_identity(session, t, company)
    fallback = rules_draft(ctx, tone, sender, tz, first=not thread)
    row = await agents.get_settings_row(session, t)
    if row.engine != Engine.LLM:
        await session.commit()
        return Draft(fallback, "rules")
    why_not = agents.llm_ready(row)
    if not why_not and agents.calls_this_month(row) >= row.monthly_call_limit:
        why_not = f"monthly limit of {row.monthly_call_limit} LLM calls reached"
    if why_not:
        await session.commit()
        return Draft(fallback, "rules_fallback", note=f"Rules used: {why_not}")
    facts = json.dumps(_facts(ctx, tz), default=str, indent=1)
    if thread:
        prompt = (
            f"Thread so far (oldest first):\n{json.dumps(thread, indent=1)}\n\n"
            f"Facts:\n{facts}\n\nTone: {TONE_HINT[tone]}\nWrite our next reply."
        )
    else:
        prompt = (
            f"Facts:\n{facts}\n\nTone: {TONE_HINT[tone]}\nWrite a short first message "
            "giving them an update on the shipment (or a friendly check-in if there is none)."
        )
    try:
        reply_ = await providers.complete(
            agents.llm_config(row), DRAFT_SYSTEM.format(company=company, sender=sender), prompt
        )
    except LLMError as exc:
        row.last_error = exc.message[:500]
        await session.commit()
        return Draft(fallback, "rules_fallback", note=f"Rules used: {exc.message}")
    agents.record_usage(row, reply_)
    await session.commit()
    return Draft(reply_.text.strip(), "llm", model=row.model)


async def pending_email_drafts(session: AsyncSession, t: uuid.UUID) -> list[AgentSuggestion]:
    return list(
        await session.scalars(
            select(AgentSuggestion)
            .where(
                AgentSuggestion.tenant_id == t,
                AgentSuggestion.status == SuggestionStatus.OPEN,
                AgentSuggestion.kind.in_(("email_customer", "cold_chain_email", "reply_message")),
            )
            .order_by(AgentSuggestion.created_at.desc())
        )
    )


def shipment_id_from_href(href: str) -> uuid.UUID | None:
    """Suggestions link to /shipments/<id>."""
    m = re.match(r"^/shipments/([0-9a-fA-F-]{36})", href or "")
    return uuid.UUID(m.group(1)) if m else None
