"""Global search for the command palette: one query across shipments, customers, fleet,
route plans, documents and conversations.

Every read endpoint behind these groups is open to any member of the workspace (`get_tenant`),
so the palette shows the same: no role filtering beyond what the source lists do (removed
drivers and vehicles stay hidden). Matching is case-insensitive; within a group exact matches
come first, then prefixes, then word starts, then anything containing the text.
"""

from collections.abc import Callable
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import ColumnElement, case, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.tenancy import TenantContext, get_tenant, get_tenant_session
from app.modules.crm.models import Contact, Customer
from app.modules.documents.models import Document
from app.modules.fleet.models import Driver, Vehicle
from app.modules.inbox.models import Conversation, ConversationStatus
from app.modules.routeplans.models import RoutePlan, RouteStop
from app.modules.shipments.models import Shipment
from app.modules.shipments.state import ACTIVE_STATUSES

router = APIRouter(prefix="/v1/search", tags=["search"])

Kind = Literal[
    "shipment",
    "customer",
    "driver",
    "vehicle",
    "route_plan",
    "exception",
    "document",
    "conversation",
]


class SearchHit(BaseModel):
    kind: Kind
    id: str
    title: str
    subtitle: str
    href: str  # web route that opens it
    badge: str | None = None  # status, when the thing has one
    image: str | None = None  # web path of a photo (drivers with an uploaded headshot)
    related: bool = False  # found because it belongs to the shipment searched for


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
    exception: int = 0
    document: int = 0
    conversation: int = 0


class SearchOut(BaseModel):
    query: str
    total: int
    counts: SearchCounts
    groups: list[SearchGroup]  # only groups with matches, in a fixed order
    # When the query names one shipment: a question the operations analyst can answer about it.
    ask: str | None = None
    ask_shipment_id: str | None = None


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


def _zone(tz: str) -> ZoneInfo:
    try:
        return ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        return ZoneInfo("UTC")


def _clock(dt, zone: ZoneInfo) -> str:
    return dt.astimezone(zone).strftime("%I:%M %p").lstrip("0")


def shipment_hit(s: Shipment, customer: str, zone: ZoneInfo, related: bool = False) -> SearchHit:
    late = s.delay_minutes > 0
    badge = (
        "failed"
        if s.status == "failed"
        else ("delayed" if late else ("at_risk" if s.risk_level != "low" else s.status))
    )
    parts = [
        customer,
        f"{s.pallets} pallets" if s.pallets else "",
        f"ETA {_clock(s.eta, zone)}"
        if s.eta and s.status not in ("delivered", "cancelled")
        else "",
        f"window {_clock(s.delivery_window_start, zone)} to {_clock(s.delivery_window_end, zone)}",
    ]
    return SearchHit(
        kind="shipment",
        id=str(s.id),
        title=f"{s.number} · {s.origin_city} to {s.destination_city}",
        subtitle=_join(*parts),
        href=f"/shipments/{s.id}",
        badge=badge,
        related=related,
    )


async def _shipments(session, t, q, limit, zone) -> tuple[int, list[SearchHit]]:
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
    hits = [shipment_hit(s, customer, zone) for s, customer in rows]
    return await _count(session, base), hits


async def customer_hits(session, t, customers: list[Customer], related=False) -> list[SearchHit]:
    ids = [c.id for c in customers]
    active = dict(
        (
            await session.execute(
                select(Shipment.customer_id, func.count())
                .where(
                    Shipment.tenant_id == t,
                    Shipment.customer_id.in_(ids),
                    Shipment.status.in_(ACTIVE_STATUSES),
                )
                .group_by(Shipment.customer_id)
            )
        ).all()
    )
    first: dict = {}  # the primary contact first (ordered), then any other
    for cid, name in await session.execute(
        select(Contact.customer_id, Contact.name)
        .where(Contact.tenant_id == t, Contact.customer_id.in_(ids))
        .order_by(Contact.is_primary.desc())
    ):
        if name:
            first.setdefault(cid, name)
    return [
        SearchHit(
            kind="customer",
            id=str(c.id),
            title=c.name,
            subtitle=_join(
                "Customer",
                f"{active.get(c.id, 0)} active shipment{'s' if active.get(c.id, 0) != 1 else ''}",
                first.get(c.id, ""),
            ),
            href=f"/customers/{c.id}",
            badge=c.status,
            related=related,
        )
        for c in customers
    ]


async def _customers(session, t, q, limit, zone) -> tuple[int, list[SearchHit]]:
    def contacts(test: Test) -> ColumnElement:
        return exists(
            select(Contact.id).where(
                Contact.tenant_id == t, Contact.customer_id == Customer.id, test(Contact.name)
            )
        )

    where, rank = _match(q, [Customer.name, Customer.legal_name], contacts)
    stmt = select(Customer).where(Customer.tenant_id == t, where)
    rows = list(await session.scalars(stmt.order_by(rank, Customer.name).limit(limit)))
    return await _count(session, stmt), await customer_hits(session, t, rows)


async def driver_hits(session, t, drivers: list[Driver], related=False) -> list[SearchHit]:
    vids = {d.vehicle_id for d in drivers if d.vehicle_id}
    vehicles = (
        {v.id: v for v in await session.scalars(select(Vehicle).where(Vehicle.id.in_(vids)))}
        if vids
        else {}
    )
    out = []
    for d in drivers:
        v = vehicles.get(d.vehicle_id) if d.vehicle_id else None
        status = "onboarding" if d.onboarding else str(d.duty_status)
        out.append(
            SearchHit(
                kind="driver",
                id=str(d.id),
                title=d.name,
                subtitle=_join("Driver", d.code, _join(v.code, v.kind) if v else "", d.home_base),
                href=f"/drivers/{d.id}",
                badge=status,
                image=(
                    f"/api/drivers/{d.id}/photo?v={d.photo_key.rsplit('/', 1)[-1][:12]}"
                    if d.photo_key
                    else None
                ),
                related=related,
            )
        )
    return out


async def _drivers(session, t, q, limit, zone) -> tuple[int, list[SearchHit]]:
    where, rank = _match(q, [Driver.name, Driver.code, Driver.phone])
    stmt = select(Driver).where(Driver.tenant_id == t, Driver.is_active.is_(True), where)
    rows = list(await session.scalars(stmt.order_by(rank, Driver.name).limit(limit)))
    return await _count(session, stmt), await driver_hits(session, t, rows)


async def _vehicles(session, t, q, limit, zone) -> tuple[int, list[SearchHit]]:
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


async def _route_plans(session, t, q, limit, zone) -> tuple[int, list[SearchHit]]:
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


async def _documents(session, t, q, limit, zone) -> tuple[int, list[SearchHit]]:
    where, rank = _match(q, [Document.filename])
    stmt = select(Document).where(Document.tenant_id == t, where)
    rows = await session.scalars(stmt.order_by(rank, Document.created_at.desc()).limit(limit))
    hits = [
        SearchHit(
            kind="document",
            id=str(d.id),
            title=d.filename,
            subtitle=_join(
                _human(d.kind),
                _human(d.status) if d.status != "verified" else "verified",
                d.uploaded_by,
                d.created_at.date().isoformat(),
            ),
            href=_document_href(d),
            badge=d.status,
        )
        for d in rows
    ]
    return await _count(session, stmt), hits


async def _conversations(session, t, q, limit, zone) -> tuple[int, list[SearchHit]]:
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


async def _exceptions(session, t, q, limit, zone) -> tuple[int, list[SearchHit]]:
    from app.modules.insights.api import collect_exceptions  # reads many modules; import late

    text = q.lower()
    items = [
        e
        for e in (await collect_exceptions(session, t)).items
        if text in e.ref.lower() or text in e.title.lower() or text in e.detail.lower()
    ]
    hits = [
        SearchHit(
            kind="exception",
            id=e.id,
            title=f"{e.ref} · {e.title}",
            subtitle=_join("Exception", e.severity.capitalize(), e.impact, e.owner),
            href=e.href,
            badge=e.severity,
        )
        for e in items[:limit]
    ]
    return len(items), hits


GROUPS: list[tuple[Kind, Callable]] = [
    ("shipment", _shipments),
    ("customer", _customers),
    ("driver", _drivers),
    ("vehicle", _vehicles),
    ("route_plan", _route_plans),
    ("exception", _exceptions),
    ("document", _documents),
    ("conversation", _conversations),
]


@router.get("", response_model=SearchOut)
async def search(
    q: str = Query(default="", max_length=100),
    limit: int = Query(default=5, ge=1, le=10, description="Items per group"),
    tz: str = Query(default="UTC", max_length=64),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> SearchOut:
    text = " ".join(q.split())
    zone = _zone(tz)
    t = tenant.tenant_id
    found: dict[str, tuple[int, list[SearchHit]]] = {}
    if text:
        for kind, run in GROUPS:
            found[kind] = await run(session, t, text, limit, zone)
    ask = ask_id = None
    # One shipment named exactly (number or tracking number): bring its customer, driver,
    # vehicle, route plan and documents along, like the reference's palette.
    one = (
        await session.scalar(
            select(Shipment).where(
                Shipment.tenant_id == t,
                or_(
                    func.lower(Shipment.number) == text.lower(),
                    func.lower(Shipment.tracking_number) == text.lower(),
                ),
            )
        )
        if text
        else None
    )
    if one is not None:
        await _add_related(session, t, one, found, limit)
        ask_id = str(one.id)
        ask = (
            f"Why is {one.number} running {one.delay_minutes} minutes behind plan?"
            if one.delay_minutes > 0
            else f"Why did {one.number} fail?"
            if one.status == "failed"
            else f"Is {one.number} on track for its delivery window?"
        )
    counts = SearchCounts()
    groups: list[SearchGroup] = []
    for kind, _run in GROUPS:
        count, items = found.get(kind, (0, []))
        setattr(counts, kind, count)
        if count:
            groups.append(SearchGroup(kind=kind, count=count, items=items))
    return SearchOut(
        query=text,
        total=sum(g.count for g in groups),
        counts=counts,
        groups=groups,
        ask=ask,
        ask_shipment_id=ask_id,
    )


async def _add_related(session, t, s: Shipment, found: dict, limit: int) -> None:
    """Adds the shipment's customer, driver, vehicle, route plan and documents to the groups
    (each only once, marked `related`)."""

    def add(kind: str, hits: list[SearchHit]) -> None:
        count, items = found.get(kind, (0, []))
        have = {h.id for h in items}
        new = [h for h in hits if h.id not in have]
        found[kind] = (count + len(new), [*items, *new][: max(limit, len(items) + len(new))])

    customer = await session.get(Customer, s.customer_id)
    if customer is not None:
        add("customer", await customer_hits(session, t, [customer], related=True))
    if s.driver_id:
        driver = await session.get(Driver, s.driver_id)
        if driver is not None:
            add("driver", await driver_hits(session, t, [driver], related=True))
    if s.vehicle_id:
        v = await session.get(Vehicle, s.vehicle_id)
        if v is not None:
            add(
                "vehicle",
                [
                    SearchHit(
                        kind="vehicle",
                        id=str(v.id),
                        title=v.code,
                        subtitle=_join(
                            " ".join(p for p in (str(v.year or ""), v.make, v.model) if p), v.kind
                        ),
                        href=f"/vehicles/{v.id}",
                        badge=v.status,
                        related=True,
                    )
                ],
            )
    plans = list(
        await session.scalars(
            select(RoutePlan)
            .join(RouteStop, RouteStop.plan_id == RoutePlan.id)
            .where(RoutePlan.tenant_id == t, RouteStop.shipment_id == s.id)
            .limit(2)
        )
    )
    if plans:
        add(
            "route_plan",
            [
                SearchHit(
                    kind="route_plan",
                    id=str(p.id),
                    title=_join(p.code, p.name),
                    subtitle=_join("Route", p.plan_date.isoformat(), p.depot_name),
                    href=f"/routes?plan={p.id}",
                    badge=p.status,
                    related=True,
                )
                for p in plans
            ],
        )
    docs = list(
        await session.scalars(
            select(Document)
            .where(Document.tenant_id == t, Document.shipment_id == s.id)
            .order_by(Document.created_at.desc())
            .limit(limit)
        )
    )
    add(
        "document",
        [
            SearchHit(
                kind="document",
                id=str(d.id),
                title=d.filename,
                subtitle=_join(_human(d.kind), _human(d.status), d.uploaded_by),
                href=_document_href(d),
                badge=d.status,
                related=True,
            )
            for d in docs
        ],
    )
