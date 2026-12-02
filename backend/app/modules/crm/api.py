import uuid
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response, status
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_control_session, utcnow
from app.core.email import EmailMessage, get_email_sender
from app.core.errors import DomainError, NotFound
from app.core.files import CSV, file_route
from app.core.outbox import record_event
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.crm import importer, reports, service
from app.modules.crm.models import Customer, CustomerStatus
from app.modules.crm.schemas import (
    ContactIn,
    ContactOut,
    CustomerContactPatch,
    CustomerContractIn,
    CustomerContractOut,
    CustomerImportIn,
    CustomerImportOut,
    CustomerImportPreviewIn,
    CustomerImportPreviewOut,
    CustomerIn,
    CustomerLastInteraction,
    CustomerLocationIn,
    CustomerLocationOut,
    CustomerOnTimeOut,
    CustomerOut,
    CustomerPage,
    CustomerPatch,
    CustomerSort,
    CustomerStats,
    CustomerWeeklyReportOut,
)
from app.modules.documents.models import Document
from app.modules.identity.models import OPERATOR_ROLES, Membership, Organization, User
from app.modules.shipments.queries import CustomerShipmentStats, stats_by_customer
from app.modules.workspace.service import customer_identity

operators_only = require_role(OPERATOR_ROLES)
router = APIRouter(prefix="/v1/customers", tags=["crm"])


def _stats(raw: dict[uuid.UUID, CustomerShipmentStats]) -> dict[uuid.UUID, CustomerStats]:
    return {
        cid: CustomerStats(
            active_shipments=s.active,
            completed_shipments=s.completed,
            on_time_rate=s.on_time_rate,
            revenue_30d=s.revenue_30d,
            revenue_prev_30d=s.revenue_prev_30d,
        )
        for cid, s in raw.items()
    }


async def _add_feedback(
    session: AsyncSession, tenant_id: uuid.UUID, stats: dict[uuid.UUID, CustomerStats]
) -> None:
    """Adds each customer's NPS and average rating from delivery feedback (last 90 days)."""
    from app.modules.feedback.api import scores_by  # feedback reads crm; import late

    for cid, sc in (await scores_by(session, tenant_id, "customer_id", list(stats))).items():
        st = stats[cid]
        st.nps, st.nps_responses, st.avg_rating = sc.nps, sc.nps_responses, sc.avg_rating


async def _last_interactions(
    session: AsyncSession, tenant_id: uuid.UUID, ids: list[uuid.UUID]
) -> dict[uuid.UUID, CustomerLastInteraction]:
    """Latest message per customer, from the inbox (Communication) module."""
    from app.modules.inbox.service import last_interactions  # local: inbox imports crm models

    raw = await last_interactions(session, tenant_id, ids)
    return {cid: CustomerLastInteraction(at=at, channel=ch) for cid, (at, ch) in raw.items()}


def _out(
    customer: Customer,
    stats: dict[uuid.UUID, CustomerStats],
    last: dict[uuid.UUID, CustomerLastInteraction] | None = None,
) -> CustomerOut:
    today = utcnow().date()
    return CustomerOut(
        id=customer.id,
        name=customer.name,
        tier=customer.tier,
        status=customer.status,
        locations_summary=service.locations_summary(customer),
        health_score=customer.health_score,
        account_owner=customer.account_owner,
        account_owner_id=customer.account_owner_id,
        contact_preference=customer.contact_preference,
        payment_terms=customer.payment_terms,
        customer_since=customer.customer_since,
        legal_name=customer.legal_name,
        website=customer.website,
        industry=customer.industry,
        headquarters=customer.headquarters,
        credit_limit=customer.credit_limit,
        notes=customer.notes,
        weekly_report=customer.weekly_report,
        contacts=[
            ContactOut.model_validate(c)
            for c in sorted(customer.contacts, key=lambda c: (not c.is_primary, c.name.lower()))
        ],
        locations=[CustomerLocationOut.model_validate(loc) for loc in customer.locations],
        contracts=[
            CustomerContractOut(
                id=k.id,
                name=k.name,
                starts_on=k.starts_on,
                renews_on=k.renews_on,
                notes=k.notes,
                document_id=k.document_id,
                renews_in_days=service.renews_in_days(k, today),
            )
            for k in customer.contracts
        ],
        stats=stats.get(customer.id, CustomerStats()),
        last_interaction=(last or {}).get(customer.id),
    )


async def _full(session: AsyncSession, tenant_id: uuid.UUID, customer_id: uuid.UUID):
    """Re-reads the customer (fresh collections) and renders it with stats."""
    session.expire_all()
    customer = await service.get_customer(session, tenant_id, customer_id)
    stats = _stats(await stats_by_customer(session, tenant_id, [customer.id]))
    await _add_feedback(session, tenant_id, stats)
    last = await _last_interactions(session, tenant_id, [customer.id])
    return _out(customer, stats, last)


async def _owner_name(control: AsyncSession, tenant_id: uuid.UUID, user_id: uuid.UUID) -> str:
    row = (
        await control.execute(
            select(User.name, User.email)
            .join(Membership, Membership.user_id == User.id)
            .where(Membership.tenant_id == tenant_id, User.id == user_id)
        )
    ).first()
    if row is None:
        raise DomainError("The account owner must be a member of this workspace")
    return row.name or row.email


# ---------- List, import, export ----------


@router.get("", response_model=CustomerPage)
async def list_customers(
    q: str = Query(default="", max_length=100),
    status: CustomerStatus | None = None,
    sort: CustomerSort = "name",
    order: Literal["asc", "desc"] = "asc",
    limit: int = Query(default=25, ge=1, le=200),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> CustomerPage:
    found = await service.list_customers(
        session,
        tenant.tenant_id,
        q=q.strip(),
        status=status,
        sort=sort,
        descending=order == "desc",
        limit=limit,
        offset=offset,
    )
    stats = _stats(found.stats)
    for c in found.rows:
        stats.setdefault(c.id, CustomerStats())
    await _add_feedback(session, tenant.tenant_id, stats)
    last = await _last_interactions(session, tenant.tenant_id, [c.id for c in found.rows])
    return CustomerPage(
        items=[_out(c, stats, last) for c in found.rows], total=found.total, counts=found.counts
    )


@router.get("/export.csv", **file_route(CSV))
async def export_customers(
    q: str = Query(default="", max_length=100),
    status: CustomerStatus | None = None,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    found = await service.list_customers(
        session, tenant.tenant_id, q=q.strip(), status=status, limit=100_000
    )
    body = importer.export_csv(found.rows)
    record_event(
        session, tenant.tenant_id, "customer.exported", "customers", {"rows": len(found.rows)}
    )
    await session.commit()
    return Response(
        body,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="lanewise-customers.csv"'},
    )


@router.post("/import/preview", response_model=CustomerImportPreviewOut)
async def preview_import(
    body: CustomerImportPreviewIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Columns with a suggested field each, and how many rows are new, existing or need a fix."""
    return await importer.preview(
        session,
        tenant.tenant_id,
        body.data_base64,
        dict(body.mapping) if body.mapping is not None else None,
    )


@router.post("/import", response_model=CustomerImportOut)
async def import_customers(
    body: CustomerImportIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Creates new customers and fills empty fields of existing ones (matched by name)."""
    return await importer.run_import(
        session, tenant.tenant_id, body.data_base64, dict(body.mapping), body.filename
    )


# ---------- One customer ----------


@router.get("/{customer_id}", response_model=CustomerOut)
async def get_customer(
    customer_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> CustomerOut:
    return await _full(session, tenant.tenant_id, customer_id)


@router.post("", response_model=CustomerOut, status_code=status.HTTP_201_CREATED)
async def create_customer(
    body: CustomerIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
) -> CustomerOut:
    owner = (
        await _owner_name(control, tenant.tenant_id, body.account_owner_id)
        if body.account_owner_id
        else ""
    )
    customer = await service.create_customer(session, tenant.tenant_id, body, owner)
    return await _full(session, tenant.tenant_id, customer.id)


@router.patch("/{customer_id}", response_model=CustomerOut)
async def update_customer(
    customer_id: uuid.UUID,
    body: CustomerPatch,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
) -> CustomerOut:
    customer = await service.get_customer(session, tenant.tenant_id, customer_id)
    owner = (
        await _owner_name(control, tenant.tenant_id, body.account_owner_id)
        if body.account_owner_id
        else None
    )
    await service.update_customer(session, tenant.tenant_id, customer, body, owner)
    return await _full(session, tenant.tenant_id, customer_id)


@router.get("/{customer_id}/on-time", response_model=CustomerOnTimeOut)
async def on_time(
    customer_id: uuid.UUID,
    days: int = Query(default=30, description="30, 90 or 365"),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Delivered and on-time counts per day (30 days) or per week (90 and 365 days)."""
    if days not in (30, 90, 365):
        raise RequestValidationError(
            [{"type": "value_error", "loc": ("query", "days"), "msg": "Use 30, 90 or 365"}]
        )
    await service.get_customer(session, tenant.tenant_id, customer_id)
    return await reports.on_time_series(
        session, tenant.tenant_id, customer_id, days, utcnow().date()
    )


@router.post("/{customer_id}/weekly-report/test", response_model=CustomerWeeklyReportOut)
async def send_test_report(
    customer_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Sends the weekly on-time report to the primary contact now (doesn't change the schedule)."""
    customer = await service.get_customer(session, tenant.tenant_id, customer_id)
    org = await control.get(Organization, tenant.tenant_id)
    out = await reports.send_report(
        session, tenant.tenant_id, customer, org.name if org else "Lanewise"
    )
    await session.commit()
    return out


# ---------- Contacts ----------


@router.post(
    "/{customer_id}/contacts", response_model=CustomerOut, status_code=status.HTTP_201_CREATED
)
async def add_contact(
    customer_id: uuid.UUID,
    body: ContactIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> CustomerOut:
    customer = await service.get_customer(session, tenant.tenant_id, customer_id)
    await service.add_contact(session, tenant.tenant_id, customer, body)
    return await _full(session, tenant.tenant_id, customer_id)


@router.patch("/{customer_id}/contacts/{contact_id}", response_model=CustomerOut)
async def update_contact(
    customer_id: uuid.UUID,
    contact_id: uuid.UUID,
    body: CustomerContactPatch,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> CustomerOut:
    customer = await service.get_customer(session, tenant.tenant_id, customer_id)
    await service.update_contact(session, tenant.tenant_id, customer, contact_id, body)
    return await _full(session, tenant.tenant_id, customer_id)


@router.delete("/{customer_id}/contacts/{contact_id}", response_model=CustomerOut)
async def delete_contact(
    customer_id: uuid.UUID,
    contact_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> CustomerOut:
    customer = await service.get_customer(session, tenant.tenant_id, customer_id)
    await service.delete_contact(session, tenant.tenant_id, customer, contact_id)
    return await _full(session, tenant.tenant_id, customer_id)


# ---------- Locations ----------


@router.post(
    "/{customer_id}/locations", response_model=CustomerOut, status_code=status.HTTP_201_CREATED
)
async def add_location(
    customer_id: uuid.UUID,
    body: CustomerLocationIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> CustomerOut:
    customer = await service.get_customer(session, tenant.tenant_id, customer_id)
    await service.add_location(session, tenant.tenant_id, customer, body)
    return await _full(session, tenant.tenant_id, customer_id)


@router.put("/{customer_id}/locations/{location_id}", response_model=CustomerOut)
async def update_location(
    customer_id: uuid.UUID,
    location_id: uuid.UUID,
    body: CustomerLocationIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> CustomerOut:
    customer = await service.get_customer(session, tenant.tenant_id, customer_id)
    await service.update_location(session, tenant.tenant_id, customer, location_id, body)
    return await _full(session, tenant.tenant_id, customer_id)


@router.delete("/{customer_id}/locations/{location_id}", response_model=CustomerOut)
async def delete_location(
    customer_id: uuid.UUID,
    location_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> CustomerOut:
    customer = await service.get_customer(session, tenant.tenant_id, customer_id)
    await service.delete_location(session, tenant.tenant_id, customer, location_id)
    return await _full(session, tenant.tenant_id, customer_id)


# ---------- Contracts ----------


async def _check_document(
    session: AsyncSession, tenant_id: uuid.UUID, document_id: uuid.UUID | None
) -> None:
    if document_id is None:
        return
    found = await session.scalar(
        select(Document.id).where(Document.tenant_id == tenant_id, Document.id == document_id)
    )
    if found is None:
        raise NotFound("Document not found")


@router.post(
    "/{customer_id}/contracts", response_model=CustomerOut, status_code=status.HTTP_201_CREATED
)
async def add_contract(
    customer_id: uuid.UUID,
    body: CustomerContractIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> CustomerOut:
    customer = await service.get_customer(session, tenant.tenant_id, customer_id)
    await _check_document(session, tenant.tenant_id, body.document_id)
    await service.add_contract(session, tenant.tenant_id, customer, body)
    return await _full(session, tenant.tenant_id, customer_id)


@router.put("/{customer_id}/contracts/{contract_id}", response_model=CustomerOut)
async def update_contract(
    customer_id: uuid.UUID,
    contract_id: uuid.UUID,
    body: CustomerContractIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> CustomerOut:
    customer = await service.get_customer(session, tenant.tenant_id, customer_id)
    await _check_document(session, tenant.tenant_id, body.document_id)
    await service.update_contract(session, tenant.tenant_id, customer, contract_id, body)
    return await _full(session, tenant.tenant_id, customer_id)


@router.delete("/{customer_id}/contracts/{contract_id}", response_model=CustomerOut)
async def delete_contract(
    customer_id: uuid.UUID,
    contract_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> CustomerOut:
    customer = await service.get_customer(session, tenant.tenant_id, customer_id)
    await service.delete_contract(session, tenant.tenant_id, customer, contract_id)
    return await _full(session, tenant.tenant_id, customer_id)


# ---------- Email ----------


class EmailContactIn(BaseModel):
    contact_id: uuid.UUID | None = Field(
        default=None, description="Defaults to the primary contact"
    )
    subject: str = Field(default="", max_length=200)
    body: str = Field(min_length=1, max_length=10_000)


class EmailContactOut(BaseModel):
    to: str
    name: str


@router.post("/{customer_id}/email", response_model=EmailContactOut)
async def email_contact(
    customer_id: uuid.UUID,
    body: EmailContactIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Email one of the customer's contacts (the inbox's Send)."""
    customer = await service.get_customer(session, tenant.tenant_id, customer_id)
    contacts = customer.contacts
    if body.contact_id:
        contact = next((c for c in contacts if c.id == body.contact_id), None)
    else:
        contact = service.primary_contact(customer)
    if contact is None:
        raise NotFound("Contact not found")
    if not contact.email:
        raise DomainError(f"{contact.name} has no email address")
    org = await control.get(Organization, tenant.tenant_id)
    company = org.name if org else "Lanewise"
    from_name, reply_to = await customer_identity(session, tenant.tenant_id, company)
    await get_email_sender().send(
        EmailMessage(
            to=contact.email,
            subject=body.subject.strip() or f"Update from {from_name}",
            text=body.body.strip(),
            from_name=from_name,
            reply_to=reply_to,
        )
    )
    record_event(
        session,
        tenant.tenant_id,
        "customer.emailed",
        str(customer.id),
        {"contact": str(contact.id), "by": str(tenant.user_id)},
    )
    from app.modules.inbox.service import log_outbound_email

    user = await control.get(User, tenant.user_id)
    await log_outbound_email(  # shows in the customer's inbox thread
        session,
        tenant.tenant_id,
        customer_id=customer.id,
        contact_id=contact.id,
        to=contact.email,
        name=contact.name,
        subject=body.subject.strip() or f"Update from {from_name}",
        body=body.body.strip(),
        author=user.name if user else "Someone",
    )
    await session.commit()
    return EmailContactOut(to=contact.email, name=contact.name)
