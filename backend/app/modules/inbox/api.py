import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_control_session
from app.core.errors import DomainError
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.ai.agents import AGENTS
from app.modules.crm.models import Contact
from app.modules.crm.queries import customer_names
from app.modules.identity.models import OPERATOR_ROLES, Organization, User
from app.modules.inbox import service
from app.modules.inbox.models import Conversation, Message, MessageTemplate
from app.modules.inbox.service import Context
from app.modules.shipments.models import Shipment

operators_only = require_role(OPERATOR_ROLES)
router = APIRouter(prefix="/v1/inbox", tags=["inbox"])

Kind = Literal["customer", "driver", "internal"]
Tone = Literal["professional", "concise", "reassuring"]


# ---------------------------------------------------------------- schemas


class InboxCounts(BaseModel):
    customers: int = 0
    drivers: int = 0
    internal: int = 0
    ai_drafts: int = 0
    unread: int = 0


class ConversationOut(BaseModel):
    id: uuid.UUID
    kind: Kind
    name: str
    role: str  # the contact's title, "Driver", or "Team"
    company: str
    customer_id: uuid.UUID | None
    contact_id: uuid.UUID | None
    driver_id: uuid.UUID | None
    shipment_id: uuid.UUID | None
    shipment_number: str
    subject: str
    channel: Literal["email", "sms", "note"]
    status: Literal["open", "archived"]
    last_message_at: datetime
    last_preview: str
    unread: bool


class ConversationPage(BaseModel):
    items: list[ConversationOut]
    total: int
    counts: InboxCounts


class MessageOut(BaseModel):
    id: uuid.UUID
    direction: Literal["in", "out", "note", "event"]
    channel: Literal["email", "sms", "note"]
    author_name: str
    author_kind: Literal["person", "agent", "customer", "driver", "system"]
    approved_by: str
    to_address: str
    subject: str
    body: str
    sent_at: datetime
    status: Literal["sent", "failed", "draft"]
    error: str


class InboxCustomerBrief(BaseModel):
    id: uuid.UUID
    name: str
    tier: str
    contact_preference: str
    health_score: int
    open_threads: int


class InboxContactBrief(BaseModel):
    id: uuid.UUID
    name: str
    title: str
    email: str
    phone: str


class InboxDriverBrief(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    phone: str
    email: str
    home_base: str


class InboxShipmentBrief(BaseModel):
    id: uuid.UUID
    number: str
    customer_name: str
    customer_reference: str
    status: str
    risk_level: str
    origin_city: str
    origin_region: str
    destination_name: str
    destination_city: str
    destination_region: str
    pickup_window_start: datetime
    delivery_window_start: datetime
    delivery_window_end: datetime
    eta: datetime | None
    driver_name: str
    vehicle_label: str
    pallets: int
    carrier: str
    tracking_number: str
    delay_minutes: int
    status_note: str


class ConversationDetail(BaseModel):
    conversation: ConversationOut
    messages: list[MessageOut]
    customer: InboxCustomerBrief | None
    contact: InboxContactBrief | None
    driver: InboxDriverBrief | None
    shipment: InboxShipmentBrief | None


class ConversationIn(BaseModel):
    kind: Kind
    contact_id: uuid.UUID | None = Field(default=None, description="For kind=customer")
    driver_id: uuid.UUID | None = Field(default=None, description="For kind=driver")
    shipment_id: uuid.UUID | None = None
    channel: Literal["email", "sms", "note"] = "email"
    subject: str = Field(default="", max_length=200)
    body: str = Field(min_length=1, max_length=10_000)
    template_id: uuid.UUID | None = Field(
        default=None, description="The template used, to count its uses"
    )


class ReplyIn(BaseModel):
    body: str = Field(min_length=1, max_length=10_000)
    subject: str = Field(default="", max_length=200)
    template_id: uuid.UUID | None = None


class NoteIn(BaseModel):
    body: str = Field(min_length=1, max_length=10_000)


class ConversationPatch(BaseModel):
    unread: bool | None = None
    status: Literal["open", "archived"] | None = None


class DraftIn(BaseModel):
    tone: Tone = "professional"


class NewDraftIn(BaseModel):
    tone: Tone = "professional"
    contact_id: uuid.UUID | None = None
    driver_id: uuid.UUID | None = None
    shipment_id: uuid.UUID | None = None


class DraftOut(BaseModel):
    text: str
    engine: Literal["llm", "rules", "rules_fallback"]
    model: str
    note: str


class TemplateIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    channel: Literal["email", "sms"] = "email"
    subject: str = Field(default="", max_length=200)
    body: str = Field(min_length=1, max_length=5_000)
    auto_send: bool = Field(
        default=False,
        description="Recorded preference: the customer agent may send it on its own. "
        "Nothing is sent automatically because of it.",
    )


class TemplateOut(BaseModel):
    id: uuid.UUID
    name: str
    channel: Literal["email", "sms"]
    subject: str
    body: str
    auto_send: bool
    use_count: int
    updated_at: datetime


class RenderIn(BaseModel):
    template_id: uuid.UUID | None = Field(default=None, description="Or give subject and body")
    subject: str = Field(default="", max_length=200)
    body: str = Field(default="", max_length=5_000)
    conversation_id: uuid.UUID | None = None
    shipment_id: uuid.UUID | None = None
    contact_id: uuid.UUID | None = None
    driver_id: uuid.UUID | None = None
    sample: bool = Field(
        default=False, description="No context given: use the most recent active shipment"
    )


class RenderOut(BaseModel):
    subject: str
    body: str
    missing: list[str]  # tokens left as {token} because the value isn't known
    shipment_number: str
    recipient: str  # "Laura Bennett, Harborline Retail" — who the preview is addressed to


class AIDraftOut(BaseModel):
    id: uuid.UUID  # the agent suggestion (approve/dismiss it under /v1/agents/suggestions)
    title: str
    agent: str  # who drafted it, e.g. "customer" or "inbox"
    agent_label: str
    subject: str
    body: str
    to: str
    customer_id: uuid.UUID | None
    customer_name: str
    contact_id: uuid.UUID | None
    contact_name: str
    shipment_id: uuid.UUID | None
    shipment_number: str
    impact: str
    engine: str
    model: str
    note: str
    created_at: datetime


class AIDraftsOut(BaseModel):
    items: list[AIDraftOut]


# ---------------------------------------------------------------- helpers


async def _author(control: AsyncSession, tenant: TenantContext) -> str:
    user = await control.get(User, tenant.user_id)
    return user.name if user else "Someone"


async def _company(control: AsyncSession, tenant: TenantContext) -> str:
    org = await control.get(Organization, tenant.tenant_id)
    return org.name if org else "Lanewise"


async def _pairs(session: AsyncSession, stmt) -> dict:
    return {row[0]: row[1] for row in await session.execute(stmt)}


def _uuid(value: object) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(value)) if value else None
    except ValueError:
        return None


async def _outs(
    session: AsyncSession, t: uuid.UUID, rows: list[Conversation]
) -> list[ConversationOut]:
    names = await customer_names(session, t, {c.customer_id for c in rows if c.customer_id})
    contact_ids = {c.contact_id for c in rows if c.contact_id}
    titles = (
        await _pairs(
            session,
            select(Contact.id, Contact.title).where(
                Contact.tenant_id == t, Contact.id.in_(contact_ids)
            ),
        )
        if contact_ids
        else {}
    )
    shipment_ids = {c.shipment_id for c in rows if c.shipment_id}
    numbers = (
        await _pairs(
            session,
            select(Shipment.id, Shipment.number).where(
                Shipment.tenant_id == t, Shipment.id.in_(shipment_ids)
            ),
        )
        if shipment_ids
        else {}
    )

    def role(c: Conversation) -> str:
        if c.kind == "driver":
            return "Driver"
        if c.kind == "internal":
            return "Team"
        return titles.get(c.contact_id, "") if c.contact_id else ""

    return [
        ConversationOut(
            id=c.id,
            kind=c.kind,
            name=c.name,
            role=role(c),
            company=names.get(c.customer_id, "") if c.customer_id else "",
            customer_id=c.customer_id,
            contact_id=c.contact_id,
            driver_id=c.driver_id,
            shipment_id=c.shipment_id,
            shipment_number=numbers.get(c.shipment_id, "") if c.shipment_id else "",
            subject=c.subject,
            channel=c.channel,
            status=c.status,
            last_message_at=c.last_message_at,
            last_preview=c.last_preview,
            unread=c.unread,
        )
        for c in rows
    ]


def _message_out(m: Message) -> MessageOut:
    return MessageOut.model_validate(m, from_attributes=True)


def _template_out(tpl: MessageTemplate) -> TemplateOut:
    return TemplateOut.model_validate(tpl, from_attributes=True)


async def _detail(session: AsyncSession, t: uuid.UUID, c: Conversation) -> ConversationDetail:
    ctx: Context = await service.load_context(session, t, c)
    (out,) = await _outs(session, t, [c])
    customer = None
    if ctx.customer:
        threads = await service.open_threads_by_customer(session, t, {ctx.customer.id})
        customer = InboxCustomerBrief(
            id=ctx.customer.id,
            name=ctx.customer.name,
            tier=ctx.customer.tier,
            contact_preference=ctx.customer.contact_preference,
            health_score=ctx.customer.health_score,
            open_threads=threads.get(ctx.customer.id, 0),
        )
    s = ctx.shipment
    shipment = None
    if s:
        names = await customer_names(session, t, {s.customer_id})
        shipment = InboxShipmentBrief(
            **{f: getattr(s, f) for f in InboxShipmentBrief.model_fields if f != "customer_name"},
            customer_name=names.get(s.customer_id, ""),
        )
    return ConversationDetail(
        conversation=out,
        messages=[_message_out(m) for m in await service.messages_of(session, t, c.id)],
        customer=customer,
        contact=InboxContactBrief.model_validate(ctx.contact, from_attributes=True)
        if ctx.contact
        else None,
        driver=InboxDriverBrief.model_validate(ctx.driver, from_attributes=True)
        if ctx.driver
        else None,
        shipment=shipment,
    )


# ---------------------------------------------------------------- conversations


@router.get("/conversations", response_model=ConversationPage)
async def list_conversations(
    kind: Kind | None = None,
    q: str = Query(default="", max_length=100),
    status: Literal["open", "archived", "all"] = "open",
    unread: bool | None = None,
    customer_id: uuid.UUID | None = None,
    driver_id: uuid.UUID | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Threads, most recent first. `counts` are per tab (open threads) for the whole inbox."""
    t = tenant.tenant_id
    rows, total = await service.list_conversations(
        session,
        t,
        kind=kind,
        q=q,
        status=status,
        unread=unread,
        limit=limit,
        offset=offset,
        customer_id=customer_id,
        driver_id=driver_id,
    )
    return ConversationPage(
        items=await _outs(session, t, rows),
        total=total,
        counts=InboxCounts(**await service.open_counts(session, t)),
    )


@router.get("/counts", response_model=InboxCounts)
async def inbox_counts(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    return InboxCounts(**await service.open_counts(session, tenant.tenant_id))


@router.get("/conversations/{conversation_id}", response_model=ConversationDetail)
async def get_conversation(
    conversation_id: uuid.UUID,
    mark_read: bool = Query(default=False, description="Opening the thread marks it read"),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    c = await service.get_conversation(session, tenant.tenant_id, conversation_id)
    if mark_read and c.unread:
        c.unread = False
        await session.commit()
    return await _detail(session, tenant.tenant_id, c)


@router.post(
    "/conversations", response_model=ConversationDetail, status_code=status.HTTP_201_CREATED
)
async def create_conversation(
    body: ConversationIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """New message. Email is sent now; SMS is refused (not connected); internal is a note."""
    c = await service.create_conversation(
        session,
        tenant.tenant_id,
        kind=body.kind,
        contact_id=body.contact_id,
        driver_id=body.driver_id,
        shipment_id=body.shipment_id,
        channel=body.channel,
        subject=body.subject,
        body=body.body,
        template_id=body.template_id,
        author=await _author(control, tenant),
        company=await _company(control, tenant),
    )
    return await _detail(session, tenant.tenant_id, c)


@router.post("/conversations/{conversation_id}/reply", response_model=ConversationDetail)
async def reply(
    conversation_id: uuid.UUID,
    body: ReplyIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    t = tenant.tenant_id
    c = await service.get_conversation(session, t, conversation_id)
    await service.reply(
        session,
        t,
        c,
        body=body.body,
        subject=body.subject,
        template_id=body.template_id,
        author=await _author(control, tenant),
        company=await _company(control, tenant),
    )
    return await _detail(session, t, c)


@router.post("/conversations/{conversation_id}/notes", response_model=ConversationDetail)
async def add_note(
    conversation_id: uuid.UUID,
    body: NoteIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """An internal note on the thread. Only the team sees it; nothing is sent."""
    t = tenant.tenant_id
    c = await service.get_conversation(session, t, conversation_id)
    await service.add_note(session, t, c, body=body.body, author=await _author(control, tenant))
    return await _detail(session, t, c)


@router.patch("/conversations/{conversation_id}", response_model=ConversationOut)
async def update_conversation(
    conversation_id: uuid.UUID,
    body: ConversationPatch,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Mark read or unread; archive or unarchive."""
    t = tenant.tenant_id
    c = await service.get_conversation(session, t, conversation_id)
    c = await service.update_conversation(session, t, c, unread=body.unread, status=body.status)
    (out,) = await _outs(session, t, [c])
    return out


@router.post("/conversations/{conversation_id}/draft", response_model=DraftOut)
async def draft_reply(
    conversation_id: uuid.UUID,
    body: DraftIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """A reply to review, from the configured LLM (if AI settings use it) or from rules and the
    shipment's real ETA and status. Never sent automatically."""
    t = tenant.tenant_id
    c = await service.get_conversation(session, t, conversation_id)
    d = await service.draft_reply(
        session, t, c, tone=body.tone, company=await _company(control, tenant)
    )
    return DraftOut(text=d.text, engine=d.engine, model=d.model, note=d.note)


@router.post("/draft", response_model=DraftOut)
async def draft_new_message(
    body: NewDraftIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """A first message for New message, like /conversations/{id}/draft. Never sent."""
    d = await service.draft_new(
        session,
        tenant.tenant_id,
        contact_id=body.contact_id,
        driver_id=body.driver_id,
        shipment_id=body.shipment_id,
        tone=body.tone,
        company=await _company(control, tenant),
    )
    return DraftOut(text=d.text, engine=d.engine, model=d.model, note=d.note)


# ---------------------------------------------------------------- AI drafts


@router.get("/ai-drafts", response_model=AIDraftsOut)
async def ai_drafts(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """The customer agent's pending emails. Approve (optionally edited) or dismiss them with
    POST /v1/agents/suggestions/{id}/approve or /dismiss."""
    t = tenant.tenant_id
    rows = await service.pending_email_drafts(session, t)
    actions = [s.action or {} for s in rows]
    customer_ids = {u for a in actions if (u := _uuid(a.get("customer_id")))}
    contact_ids = {u for a in actions if (u := _uuid(a.get("contact_id")))}
    names = await customer_names(session, t, customer_ids)
    contacts = (
        await _pairs(
            session,
            select(Contact.id, Contact.name).where(
                Contact.tenant_id == t, Contact.id.in_(contact_ids)
            ),
        )
        if contact_ids
        else {}
    )
    items = []
    for s, a in zip(rows, actions, strict=True):
        cust, cont = _uuid(a.get("customer_id")), _uuid(a.get("contact_id"))
        items.append(
            AIDraftOut(
                id=s.id,
                title=s.title,
                agent=s.agent,
                agent_label=AGENTS.get(s.agent, {}).get("label", "AI agent"),
                subject=str(a.get("subject") or ""),
                body=s.body,
                to=str(a.get("to") or ""),
                customer_id=cust,
                customer_name=names.get(cust, "") if cust else "",
                contact_id=cont,
                contact_name=contacts.get(cont, "") if cont else "",
                # Load emails link to the shipment; inbox replies carry the thread's shipment.
                shipment_id=service.shipment_id_from_href(s.href) or _uuid(a.get("shipment_id")),
                shipment_number=s.ref
                if service.shipment_id_from_href(s.href)
                else str(a.get("shipment_number") or ""),
                impact=s.impact,
                engine=s.engine,
                model=s.model,
                note=s.note,
                created_at=s.created_at,
            )
        )
    return AIDraftsOut(items=items)


# ---------------------------------------------------------------- templates


@router.get("/templates", response_model=list[TemplateOut])
async def list_templates(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    return [_template_out(x) for x in await service.list_templates(session, tenant.tenant_id)]


@router.post("/templates", response_model=TemplateOut, status_code=status.HTTP_201_CREATED)
async def create_template(
    body: TemplateIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    tpl = await service.save_template(session, tenant.tenant_id, None, **body.model_dump())
    return _template_out(tpl)


@router.put("/templates/{template_id}", response_model=TemplateOut)
async def update_template(
    template_id: uuid.UUID,
    body: TemplateIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    tpl = await service.save_template(session, tenant.tenant_id, template_id, **body.model_dump())
    return _template_out(tpl)


@router.delete("/templates/{template_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_template(
    template_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    await service.delete_template(session, tenant.tenant_id, template_id)


@router.post("/templates/render", response_model=RenderOut)
async def render_template(
    body: RenderIn,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Fills {first name}, {shipment}, {eta}, {window}, {link} and {driver} from real data.
    A value that isn't known stays visible as its {token} and is listed in `missing`."""
    t = tenant.tenant_id
    subject, text = body.subject, body.body
    if body.template_id:
        tpl = await service._get(session, MessageTemplate, t, body.template_id, "Template")
        subject, text = tpl.subject, tpl.body
    elif not text.strip():
        raise DomainError("Give a template or a body to render")
    r = await service.render(
        session,
        t,
        subject=subject,
        body=text,
        conversation_id=body.conversation_id,
        shipment_id=body.shipment_id,
        contact_id=body.contact_id,
        driver_id=body.driver_id,
        sample=body.sample,
    )
    await session.commit()
    return RenderOut(
        subject=r.subject,
        body=r.body,
        missing=r.missing,
        shipment_number=r.shipment_number,
        recipient=r.recipient,
    )
