"""Global search for the command palette: one query across shipments, customers, fleet,
route plans, documents and conversations.

Every read endpoint behind these groups is open to any member of the workspace (`get_tenant`),
so the palette shows the same: no role filtering beyond what the source lists do (removed
drivers and vehicles stay hidden). Matching is case-insensitive; within a group exact matches
come first, then prefixes, then word starts, then anything containing the text.
"""

from collections.abc import Callable
from typing import Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import ColumnElement, case, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.tenancy import TenantContext, get_tenant, get_tenant_session
from app.modules.crm.models import Contact, Customer
from app.modules.documents.models import Document
from app.modules.fleet.models import Driver, Vehicle
from app.modules.inbox.models import Conversation, ConversationStatus
from app.modules.routeplans.models import RoutePlan
from app.modules.shipments.models import Shipment

router = APIRouter(prefix="/v1/search", tags=["search"])

Kind = Literal[
    "shipment", "customer", "driver", "vehicle", "route_plan", "document", "conversation"
]


class SearchHit(BaseModel):
    kind: Kind
    id: str
    title: str
    subtitle: str
    href: str  # web route that opens it
    badge: str | None = None  # status, when the thing has one


class SearchGroup(BaseModel):
    kind: Kind
    count: int  # all matches, not just the items returned
    items: list[SearchHit]


class SearchCounts(BaseModel):
    shipment: int = 0
    customer: int = 0
    driver: int = 0
    vehicle: int = 0
    route_plan: int = 0
    document: int = 0
    conversation: int = 0


class SearchOut(BaseModel):
    query: str
    total: int
    counts: SearchCounts
    groups: list[SearchGroup]  # only groups with matches, in a fixed order


Test = Callable[[ColumnElement], ColumnElement]


def _tests(q: str) -> tuple[Test, Test, Test, Test]:
    """exact, prefix, word start, contains: predicates on a lower-cased column."""
    s = q.lower()
    e = s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")

    def low(c: ColumnElement) -> ColumnElement:
        return func.lower(c)

    return (
        lambda c: low(c) == s,
        lambda c: low(c).like(f"{e}%", escape="\\"),
        lambda c: low(c).like(f"% {e}%", escape="\\"),
        lambda c: low(c).like(f"%{e}%", escape="\\"),
    )


def _match(
    q: str, cols: list[ColumnElement], extra: Callable[[Test], ColumnElement] | None = None
) -> tuple[ColumnElement, ColumnElement]:
    """(where clause, rank 0..3) for text in any of `cols` (or the `extra` related rows)."""
    clauses = []
    for test in _tests(q):
        clause = or_(*[test(c) for c in cols])
        if extra is not None:
            clause = or_(clause, extra(test))
        clauses.append(clause)
    rank = case((clauses[0], 0), (clauses[1], 1), (clauses[2], 2), else_=3)
    return clauses[3], rank


async def _count(session: AsyncSession, stmt) -> int:
    return await session.scalar(select(func.count()).select_from(stmt.subquery())) or 0


def _join(*parts: object) -> str:
    return " · ".join(str(p) for p in parts if p)


def _human(value: str) -> str:
    return value.replace("_", " ").capitalize()


async def _shipments(session, t, q, limit) -> tuple[int, list[SearchHit]]:
    where, rank = _match(
        q,
        [
            Shipment.number,
            Shipment.tracking_number,
            Customer.name,
            Shipment.origin_city,
            Shipment.destination_city,
        ],
    )
    base = (
        select(Shipment.id)
        .join(Customer, Customer.id == Shipment.customer_id)
        .where(Shipment.tenant_id == t, where)
    )
    rows = await session.execute(
        select(Shipment, Customer.name)
        .join(Customer, Customer.id == Shipment.customer_id)
        .where(Shipment.tenant_id == t, where)
        .order_by(rank, Shipment.created_at.desc())
        .limit(limit)
    )
    hits = []
    for s, customer in rows:
        lane = f"{s.origin_city}, {s.origin_region} → {s.destination_city}, {s.destination_region}"
        hits.append(
            SearchHit(
                kind="shipment",
                id=str(s.id),
                title=s.number,
                subtitle=_join(customer, lane, s.tracking_number),
                href=f"/shipments/{s.id}",
                badge=s.status,
            )
        )
    return await _count(session, base), hits


async def _customers(session, t, q, limit) -> tuple[int, list[SearchHit]]:
    def contacts(test: Test) -> ColumnElement:
        return exists(
            select(Contact.id).where(
                Contact.tenant_id == t, Contact.customer_id == Customer.id, test(Contact.name)
            )
        )

    where, rank = _match(q, [Customer.name, Customer.legal_name], contacts)
    stmt = select(Customer).where(Customer.tenant_id == t, where)
    rows = await session.scalars(stmt.order_by(rank, Customer.name).limit(limit))
    hits = [
        SearchHit(
            kind="customer",
            id=str(c.id),
            title=c.name,
            subtitle=_join(
                c.legal_name if c.legal_name and c.legal_name != c.name else "",
                c.locations_summary,
                _human(c.tier),
            ),
            href=f"/customers/{c.id}",
            badge=c.status,
        )
        for c in rows
    ]
    return await _count(session, stmt), hits


async def _drivers(session, t, q, limit) -> tuple[int, list[SearchHit]]:
    where, rank = _match(q, [Driver.name, Driver.code, Driver.phone])
    stmt = select(Driver).where(Driver.tenant_id == t, Driver.is_active.is_(True), where)
    rows = await session.scalars(stmt.order_by(rank, Driver.name).limit(limit))
    hits = [
        SearchHit(
            kind="driver",
            id=str(d.id),
            title=d.name,
            subtitle=_join(d.code, d.phone, d.home_base),
            href=f"/drivers/{d.id}",
            badge="onboarding" if d.onboarding else d.duty_status,
        )
        for d in rows
    ]
    return await _count(session, stmt), hits


async def _vehicles(session, t, q, limit) -> tuple[int, list[SearchHit]]:
    make_model = func.trim(Vehicle.make + " " + Vehicle.model)
    where, rank = _match(
        q, [Vehicle.code, Vehicle.plate, Vehicle.vin, Vehicle.make, Vehicle.model, make_model]
    )
    stmt = select(Vehicle).where(Vehicle.tenant_id == t, Vehicle.is_active.is_(True), where)
    rows = await session.scalars(stmt.order_by(rank, Vehicle.code).limit(limit))
    hits = [
        SearchHit(
            kind="vehicle",
            id=str(v.id),
            title=v.code,
            subtitle=_join(
                " ".join(p for p in (str(v.year or ""), v.make, v.model) if p), v.kind, v.plate
            ),
            href=f"/vehicles/{v.id}",
            badge=v.status,
        )
        for v in rows
    ]
    return await _count(session, stmt), hits


async def _route_plans(session, t, q, limit) -> tuple[int, list[SearchHit]]:
    where, rank = _match(q, [RoutePlan.code, RoutePlan.name])
    stmt = select(RoutePlan).where(RoutePlan.tenant_id == t, where)
    rows = await session.scalars(stmt.order_by(rank, RoutePlan.plan_date.desc()).limit(limit))
    hits = [
        SearchHit(
            kind="route_plan",
            id=str(p.id),
            title=_join(p.code, p.name),
            subtitle=_join(p.plan_date.isoformat(), p.depot_name),
            href=f"/routes?plan={p.id}",
            badge=p.status,
        )
        for p in rows
    ]
    return await _count(session, stmt), hits


def _document_href(d: Document) -> str:
    # Driver and vehicle pages list their documents; everything else lives on /documents.
    if d.driver_id:
        return f"/drivers/{d.driver_id}"
    if d.vehicle_id:
        return f"/vehicles/{d.vehicle_id}"
    return f"/documents?kind={d.kind}"


async def _documents(session, t, q, limit) -> tuple[int, list[SearchHit]]:
    where, rank = _match(q, [Document.filename])
    stmt = select(Document).where(Document.tenant_id == t, where)
    rows = await session.scalars(stmt.order_by(rank, Document.created_at.desc()).limit(limit))
    hits = [
        SearchHit(
            kind="document",
            id=str(d.id),
            title=d.filename,
            subtitle=_join(_human(d.kind), d.uploaded_by, d.created_at.date().isoformat()),
            href=_document_href(d),
            badge=d.status,
        )
        for d in rows
    ]
    return await _count(session, stmt), hits


async def _conversations(session, t, q, limit) -> tuple[int, list[SearchHit]]:
    where, rank = _match(q, [Conversation.name, Conversation.subject])
    stmt = select(Conversation).where(Conversation.tenant_id == t, where)
    rows = await session.scalars(
        stmt.order_by(rank, Conversation.last_message_at.desc()).limit(limit)
    )
    hits = [
        SearchHit(
            kind="conversation",
            id=str(c.id),
            title=c.name or c.subject or "Conversation",
            subtitle=_join(c.subject if c.name else "", _human(c.kind), c.channel.upper()),
            href=f"/inbox?c={c.id}",
            badge=(
                "archived"
                if c.status == ConversationStatus.ARCHIVED
                else ("unread" if c.unread else None)
            ),
        )
        for c in rows
    ]
    return await _count(session, stmt), hits


GROUPS: list[tuple[Kind, Callable]] = [
    ("shipment", _shipments),
    ("customer", _customers),
    ("driver", _drivers),
    ("vehicle", _vehicles),
    ("route_plan", _route_plans),
    ("document", _documents),
    ("conversation", _conversations),
]


@router.get("", response_model=SearchOut)
async def search(
    q: str = Query(default="", max_length=100),
    limit: int = Query(default=5, ge=1, le=10, description="Items per group"),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> SearchOut:
    text = " ".join(q.split())
    counts = SearchCounts()
    groups: list[SearchGroup] = []
    if text:
        for kind, run in GROUPS:
            count, items = await run(session, tenant.tenant_id, text, limit)
            setattr(counts, kind, count)
            if count:
                groups.append(SearchGroup(kind=kind, count=count, items=items))
    return SearchOut(query=text, total=sum(g.count for g in groups), counts=counts, groups=groups)
