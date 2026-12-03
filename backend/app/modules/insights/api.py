"""Exceptions (everything that needs a person, in one list) and analytics, read from the
operational tables. At scale these become projections fed by domain events."""

import uuid
from collections import Counter, defaultdict
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session
from app.modules.crm.queries import customer_names
from app.modules.fleet import service as fleet
from app.modules.insights.models import ReportedException
from app.modules.insights.reported import type_label
from app.modules.insights.rules import Rules, load_rules
from app.modules.orders.models import ChannelOrder, FulfillmentStatus, SalesChannel
from app.modules.returns.models import ReturnRequest, ReturnStatus
from app.modules.shipments.models import RiskLevel, Shipment
from app.modules.shipments.models import ShipmentStatus as S
from app.modules.shipments.state import ACTIVE_STATUSES

router = APIRouter(tags=["insights"])

Severity = Literal["critical", "high", "medium", "low"]
SEVERITY_RANK = {"critical": 0, "high": 1, "medium": 2, "low": 3}


class RecommendationOut(BaseModel):
    id: uuid.UUID
    agent: str
    agent_label: str
    kind: str
    title: str
    impact: str
    decision: str  # waiting | automatic | approved (see ai.reporting.decision)
    actionable: bool
    created_at: datetime


class ExceptionOut(BaseModel):
    id: str  # stable: kind + entity id
    kind: Literal[
        "failed_delivery",
        "late",
        "at_risk",
        "unassigned",
        "store_sync",
        "tracking_update",
        "return_request",
        "vehicle",
        "driver_document",
        "reported",
        "temperature",
    ]
    severity: Severity
    title: str
    detail: str
    impact: str
    href: str
    ref: str  # shipment number, store, vehicle code...
    owner: str
    occurred_at: datetime | None
    # Shipments only: the promised delivery window and the load's charge.
    window_start: datetime | None = None
    window_end: datetime | None = None
    value: Decimal | None = None
    reported_id: uuid.UUID | None = None  # logged by a person; can be resolved
    delay_minutes: int | None = None  # late loads
    hours_to_pickup: float | None = None  # loads with no driver
    # The newest agent suggestion about the same thing (matched by ref), if any.
    recommendation: RecommendationOut | None = None
    # needs_approval | auto_resolving | in_progress | monitoring | open
    status: str = "open"


class ResolvedOut(BaseModel):
    """An agent suggestion approved today: what got handled, and by whom."""

    id: uuid.UUID
    agent: str
    agent_label: str
    title: str
    impact: str
    href: str
    ref: str
    resolved_by: str
    resolved_at: datetime
    automatic: bool


class ExceptionsSummary(BaseModel):
    auto_resolved_today: int = 0
    auto_resolved_yesterday: int = 0
    resolved_today: int = 0
    avg_resolve_minutes: float | None = None  # suggestions decided today, created -> decided
    avg_resolve_minutes_7d: float | None = None
    customers_notified_today: int = 0
    customers_notified_by_ai: int = 0
    escalations_today: int = 0
    awaiting_approval: int = 0
    oldest_awaiting_at: datetime | None = None


class ExceptionCounts(BaseModel):
    all: int = 0
    critical: int = 0
    high: int = 0
    medium: int = 0
    low: int = 0


class ExceptionsOut(BaseModel):
    items: list[ExceptionOut]
    counts: ExceptionCounts
    by_kind: dict[str, int]
    late_minutes_total: int
    value_at_risk: Decimal
    monitoring: int = 0  # active shipments the agents watch
    summary: ExceptionsSummary | None = None  # only on GET /v1/exceptions
    resolved: list[ResolvedOut] = []


def _day_start(tz: str, days_ago: int = 0) -> datetime:
    try:
        zone = ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        zone = ZoneInfo("UTC")
    local = utcnow().astimezone(zone).date() - timedelta(days=days_ago)
    return datetime.combine(local, time.min, zone)


def _avg_minutes(rows) -> float | None:
    spans = [
        (r.resolved_at - r.created_at).total_seconds() / 60
        for r in rows
        if r.resolved_at and r.resolved_at >= r.created_at
    ]
    return round(sum(spans) / len(spans), 1) if spans else None


@router.get("/v1/exceptions", response_model=ExceptionsOut)
async def exceptions(
    severity: Severity | None = None,
    tz: str = Query(default="UTC", max_length=64),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    # Imported here: the agents read collect_exceptions, so a module-level import would cycle.
    from app.modules.ai import reporting
    from app.modules.ai.agents import AGENTS
    from app.modules.ai.models import AgentSuggestion, SuggestionStatus
    from app.modules.inbox.models import (
        AuthorKind,
        Conversation,
        ConversationKind,
        Direction,
        Message,
        MessageStatus,
    )

    t = tenant.tenant_id
    out = await collect_exceptions(session, t)
    today, yesterday, week = _day_start(tz), _day_start(tz, 1), _day_start(tz, 7)

    def label(agent: str) -> str:
        return AGENTS.get(agent, {}).get("label", agent)

    open_rows = list(
        await session.scalars(
            select(AgentSuggestion)
            .where(AgentSuggestion.tenant_id == t, AgentSuggestion.status == SuggestionStatus.OPEN)
            .order_by(AgentSuggestion.created_at.desc())
        )
    )
    decided = list(
        await session.scalars(
            select(AgentSuggestion)
            .where(
                AgentSuggestion.tenant_id == t,
                AgentSuggestion.status.in_([SuggestionStatus.APPROVED, SuggestionStatus.DISMISSED]),
                AgentSuggestion.resolved_at >= week,
            )
            .order_by(AgentSuggestion.resolved_at.desc())
        )
    )
    decided_today = [r for r in decided if r.resolved_at and r.resolved_at >= today]
    approved_today = [r for r in decided_today if r.status == SuggestionStatus.APPROVED]
    awaiting = [r for r in open_rows if r.action]

    # Each exception gets the newest open suggestion about it, else the newest one approved
    # today (approved while the exception is still open: the fix is under way).
    by_ref: dict[str, AgentSuggestion] = {}
    # Actionable proposals first: they are what a person has to decide on.
    ranked = [r for r in open_rows if r.action] + [r for r in open_rows if not r.action]
    for r in [*ranked, *approved_today]:
        if r.ref and r.ref not in by_ref:
            by_ref[r.ref] = r
    for e in out.items:
        r = None if e.reported_id else by_ref.get(e.ref)  # logged by hand: a person owns it
        if r is None:
            continue
        d = reporting.decision(r)
        e.recommendation = RecommendationOut(
            id=r.id,
            agent=r.agent,
            agent_label=label(r.agent),
            kind=r.kind,
            title=r.title,
            impact=r.impact,
            decision=d,
            actionable=bool(r.action),
            created_at=r.created_at,
        )
        if d == "waiting":
            e.status = "needs_approval"
        elif d == "approved":
            e.status = "in_progress"
        elif d == "automatic":
            e.status = "auto_resolving" if r.status == SuggestionStatus.APPROVED else "monitoring"

    sent = list(
        await session.scalars(
            select(Message.author_kind)
            .join(Conversation, Conversation.id == Message.conversation_id)
            .where(
                Message.tenant_id == t,
                Message.direction == Direction.OUT,
                Message.status == MessageStatus.SENT,
                Message.sent_at >= today,
                Conversation.kind == ConversationKind.CUSTOMER,
            )
        )
    )
    out.summary = ExceptionsSummary(
        auto_resolved_today=sum(1 for r in approved_today if r.automatic),
        auto_resolved_yesterday=sum(
            1
            for r in decided
            if r.automatic
            and r.status == SuggestionStatus.APPROVED
            and r.resolved_at
            and yesterday <= r.resolved_at < today
        ),
        resolved_today=len(approved_today),
        avg_resolve_minutes=_avg_minutes(decided_today),
        avg_resolve_minutes_7d=_avg_minutes(decided),
        customers_notified_today=len(sent),
        customers_notified_by_ai=sum(1 for k in sent if k == AuthorKind.AGENT),
        escalations_today=sum(
            1
            for r in [*open_rows, *decided_today]
            if r.kind == "escalate_exception" and r.created_at >= today
        ),
        awaiting_approval=len(awaiting),
        oldest_awaiting_at=min((r.created_at for r in awaiting), default=None),
    )
    out.resolved = [
        ResolvedOut(
            id=r.id,
            agent=r.agent,
            agent_label=label(r.agent),
            title=r.title,
            impact=r.impact,
            href=r.href,
            ref=r.ref,
            resolved_by=r.resolved_by,
            resolved_at=r.resolved_at,
            automatic=r.automatic,
        )
        for r in approved_today
        if r.resolved_at
    ]
    if severity is not None:
        out.items = [e for e in out.items if e.severity == severity]
    return out


async def collect_exceptions(session: AsyncSession, t: uuid.UUID) -> ExceptionsOut:
    """Everything that needs a person, most severe first (also read by the AI agents)."""
    now = utcnow()
    today = now.date()
    items: list[ExceptionOut] = []
    value_at_risk = Decimal(0)
    late_total = 0
    shipments = list(
        await session.scalars(
            select(Shipment).where(Shipment.tenant_id == t, Shipment.status.in_(ACTIVE_STATUSES))
        )
    )
    names = await customer_names(session, t, {s.customer_id for s in shipments})
    rules = Rules(await load_rules(session, t))

    def ship_extra(s: Shipment) -> dict:
        return {
            "window_start": s.delivery_window_start,
            "window_end": s.delivery_window_end,
            "value": s.rate_amount,
        }

    for s in shipments:
        href = f"/shipments/{s.id}"
        who = names.get(s.customer_id, "")
        lane = f"{s.origin_city} → {s.destination_city}"
        raised = False
        if s.status == S.FAILED:
            sev = rules.severity("failed_delivery")
            if sev is None:
                continue
            items.append(
                ExceptionOut(
                    id=f"failed:{s.id}",
                    kind="failed_delivery",
                    severity=sev,
                    title=" · ".join(x for x in ("Failed delivery", s.status_note.lower()) if x),
                    detail=f"{who} · {lane}",
                    impact="Redelivery needed",
                    href=href,
                    ref=s.number,
                    owner=s.driver_name,
                    occurred_at=s.updated_at,
                    **ship_extra(s),
                )
            )
            value_at_risk += s.rate_amount or 0
            continue
        if s.delay_minutes > 0 and (sev := rules.severity("late", s.delay_minutes)):
            raised = True
            late_total += s.delay_minutes
            items.append(
                ExceptionOut(
                    id=f"late:{s.id}",
                    kind="late",
                    severity=sev,
                    delay_minutes=s.delay_minutes,
                    title=f"Running {s.delay_minutes} min late",
                    detail=f"{who} · {lane}{' · ' + s.route_label if s.route_label else ''}",
                    impact=f"+{s.delay_minutes} min vs plan",
                    href=href,
                    ref=s.number,
                    owner=s.driver_name,
                    occurred_at=s.updated_at,
                    **ship_extra(s),
                )
            )
            value_at_risk += s.rate_amount or 0
        risk_trigger = "at_risk_high" if s.risk_level == RiskLevel.HIGH else "at_risk_medium"
        if not raised and s.risk_level != RiskLevel.LOW and (sev := rules.severity(risk_trigger)):
            items.append(
                ExceptionOut(
                    id=f"risk:{s.id}",
                    kind="at_risk",
                    severity=sev,
                    title="May miss its delivery window",
                    detail=f"{who} · {lane}",
                    impact=f"{s.risk_level} risk",
                    href=href,
                    ref=s.number,
                    owner=s.driver_name,
                    occurred_at=s.updated_at,
                    **ship_extra(s),
                )
            )
        hours = (s.pickup_window_start - now).total_seconds() / 3600
        if (
            s.status == S.BOOKED
            and not s.driver_name
            and (sev := rules.severity("unassigned", hours))
        ):
            items.append(
                ExceptionOut(
                    id=f"unassigned:{s.id}",
                    kind="unassigned",
                    severity=sev,
                    hours_to_pickup=round(hours, 1),
                    title="No driver for a pickup "
                    + (f"in {max(0, round(hours))} h" if hours >= 1 else "within the hour"),
                    detail=f"{who} · {lane}",
                    impact="Pickup may be missed",
                    href=f"/dispatch?selected={s.id}",
                    ref=s.number,
                    owner="",
                    occurred_at=s.created_at,
                    **ship_extra(s),
                )
            )
    by_id = {s.id: s for s in shipments}
    for r in await session.scalars(
        select(ReportedException).where(
            ReportedException.tenant_id == t, ReportedException.status == "open"
        )
    ):
        s = by_id.get(r.shipment_id) or await session.get(Shipment, r.shipment_id)
        if s is None:
            continue
        who = names.get(s.customer_id) or (await customer_names(session, t, {s.customer_id})).get(
            s.customer_id, ""
        )
        items.append(
            ExceptionOut(
                id=f"reported:{r.id}",
                kind="reported",
                severity=r.severity,
                title=type_label(r.type) + " · logged",
                detail=f"{who} · {r.description}",
                impact=f"Logged by {r.reported_by}" if r.reported_by else "Logged by hand",
                href=f"/shipments/{s.id}",
                ref=s.number,
                owner=s.driver_name,
                occurred_at=r.created_at,
                reported_id=r.id,
                **ship_extra(s),
            )
        )
    # Sensors: a shipment on its way that went (or is) outside its temperature range.
    sev_temp = rules.severity("temperature")
    if sev_temp:
        from app.modules.iot.models import Excursion

        rows = await session.execute(
            select(Excursion, Shipment)
            .join(Shipment, Shipment.id == Excursion.shipment_id)
            .where(Excursion.tenant_id == t, Shipment.status.in_(ACTIVE_STATUSES))
            .order_by(Excursion.started_at.desc())
        )
        seen_temp: set = set()
        for e, s in rows.all():
            if s.id in seen_temp:
                continue  # the newest excursion speaks for the shipment
            seen_temp.add(s.id)
            word = "above" if e.direction == "high" else "below"
            items.append(
                ExceptionOut(
                    id=f"temperature:{s.id}",
                    kind="temperature",
                    severity=sev_temp,
                    title="Temperature out of range"
                    if e.ended_at is None
                    else "Was out of temperature range",
                    detail=(
                        f"{s.number}: reached {e.worst_c} °C, {word} the {e.limit_c} °C limit"
                        + ("" if e.ended_at is None else " (back in range now)")
                    ),
                    impact="The goods may be damaged; the customer may need to know",
                    href=f"/shipments/{s.id}",
                    ref=s.number,
                    owner=s.driver_name,
                    occurred_at=e.started_at,
                    **ship_extra(s),
                )
            )
    for store in await session.scalars(
        select(SalesChannel).where(SalesChannel.tenant_id == t, SalesChannel.is_active.is_(True))
    ):
        if store.last_error and (sev := rules.severity("store_sync")):
            items.append(
                ExceptionOut(
                    id=f"store:{store.id}",
                    kind="store_sync",
                    severity=sev,
                    title="Store sync failing",
                    detail=store.last_error[:200],
                    impact="New orders aren't imported",
                    href="/settings/integrations",
                    ref=store.name,
                    owner="",
                    occurred_at=store.last_synced_at,
                )
            )
    for o in await session.scalars(
        select(ChannelOrder).where(
            ChannelOrder.tenant_id == t, ChannelOrder.fulfillment_status == FulfillmentStatus.FAILED
        )
    ):
        if not (sev := rules.severity("tracking_not_sent")):
            break
        items.append(
            ExceptionOut(
                id=f"fulfil:{o.id}",
                kind="tracking_update",
                severity=sev,
                title="Tracking not sent to the store",
                detail=o.fulfillment_error[:200],
                impact="Buyer has no tracking",
                href="/orders?status=shipped",
                ref=o.number,
                owner="",
                occurred_at=o.updated_at,
            )
        )
    for r in await session.scalars(
        select(ReturnRequest).where(
            ReturnRequest.tenant_id == t, ReturnRequest.status == ReturnStatus.REQUESTED
        )
    ):
        if not (sev := rules.severity("return_requested")):
            break
        items.append(
            ExceptionOut(
                id=f"return:{r.id}",
                kind="return_request",
                severity=sev,
                title="Return request to review",
                detail=r.notes[:200] or r.reason.replace("_", " "),
                impact="Buyer waiting",
                href="/returns",
                ref=r.number,
                owner="",
                occurred_at=r.created_at,
            )
        )
    for v in await fleet.list_vehicles(session, t):
        alerts = fleet.vehicle_alerts(v, today)
        overdue = any("overdue" in a or "Out of service" in a for a in alerts)
        if alerts and (sev := rules.severity("vehicle_overdue" if overdue else "vehicle_due")):
            items.append(
                ExceptionOut(
                    id=f"vehicle:{v.id}",
                    kind="vehicle",
                    severity=sev,
                    title=alerts[0],
                    detail=" · ".join(alerts[1:]) or f"{v.kind} {v.make} {v.model}".strip(),
                    impact="Vehicle availability",
                    href=f"/vehicles/{v.id}",
                    ref=v.code,
                    owner="",
                    occurred_at=None,
                )
            )
    for d in await fleet.list_drivers(session, t):
        alerts = fleet.driver_alerts(d, today)
        expired = any("expired" in a for a in alerts)
        if alerts and (
            sev := rules.severity("document_expired" if expired else "document_expiring")
        ):
            items.append(
                ExceptionOut(
                    id=f"driver:{d.id}",
                    kind="driver_document",
                    severity=sev,
                    title=alerts[0],
                    detail=" · ".join(alerts[1:]) or d.name,
                    impact="Driver can't be dispatched once expired",
                    href=f"/drivers/{d.id}",
                    ref=d.name,
                    owner="",
                    occurred_at=None,
                )
            )
    items.sort(
        key=lambda e: (
            SEVERITY_RANK[e.severity],
            -(e.occurred_at.timestamp() if e.occurred_at else 0),
        )
    )
    counts = ExceptionCounts(all=len(items))
    for e in items:
        setattr(counts, e.severity, getattr(counts, e.severity) + 1)
    return ExceptionsOut(
        items=items,
        counts=counts,
        by_kind=dict(Counter(e.kind for e in items)),
        late_minutes_total=late_total,
        value_at_risk=value_at_risk,
        monitoring=len(shipments),
    )


# ---------------------------------------------------------------- analytics


class DayPoint(BaseModel):
    day: date
    delivered: int
    on_time: int
    late: int
    revenue: Decimal


class CustomerRevenue(BaseModel):
    customer_id: uuid.UUID
    name: str
    revenue: Decimal
    shipments: int


class LaneStat(BaseModel):
    lane: str
    shipments: int
    on_time_rate: float | None
    avg_delay_minutes: float


class DriverStat(BaseModel):
    driver_id: uuid.UUID | None
    name: str
    deliveries: int
    on_time_rate: float | None


class AnalyticsOut(BaseModel):
    days: int
    start: date
    end: date
    delivered: int
    on_time_rate: float | None
    on_time_rate_prev: float | None
    revenue: Decimal
    revenue_prev: Decimal
    revenue_per_shipment: Decimal | None
    revenue_per_mile: Decimal | None
    avg_transit_minutes: float | None
    exceptions_per_100: float | None
    fleet_utilization: float | None
    series: list[DayPoint]
    by_customer: list[CustomerRevenue]
    lanes: list[LaneStat]
    drivers: list[DriverStat]
    delay_mix: dict[str, int]


def _rate(on_time: int, total: int) -> float | None:
    return round(on_time / total, 4) if total else None


@router.get("/v1/analytics", response_model=AnalyticsOut)
async def analytics(
    days: int = Query(default=30, ge=7, le=90),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    t = tenant.tenant_id
    now = utcnow()
    end = now.date()
    start = end - timedelta(days=days - 1)
    prev_start = start - timedelta(days=days)
    rows = list(
        await session.scalars(
            select(Shipment).where(
                Shipment.tenant_id == t,
                Shipment.status.in_([S.DELIVERED, S.FAILED]),
                Shipment.delivery_window_start
                >= datetime.combine(prev_start, datetime.min.time(), now.tzinfo),
            )
        )
    )
    cur = [s for s in rows if s.delivery_window_start.date() >= start]
    prev = [s for s in rows if s.delivery_window_start.date() < start]
    delivered = [s for s in cur if s.status == S.DELIVERED]
    prev_delivered = [s for s in prev if s.status == S.DELIVERED]

    series: dict[date, DayPoint] = {
        start + timedelta(days=i): DayPoint(
            day=start + timedelta(days=i), delivered=0, on_time=0, late=0, revenue=Decimal(0)
        )
        for i in range(days)
    }
    by_customer: dict[uuid.UUID, list[Shipment]] = defaultdict(list)
    lanes: dict[str, list[Shipment]] = defaultdict(list)
    drivers: dict[tuple[uuid.UUID | None, str], list[Shipment]] = defaultdict(list)
    for s in delivered:
        p = series.get(s.delivery_window_start.date())
        if p:
            p.delivered += 1
            p.on_time += int(s.delay_minutes == 0)
            p.late += int(s.delay_minutes > 0)
            p.revenue += s.rate_amount or 0
        by_customer[s.customer_id].append(s)
        lanes[f"{s.origin_city} → {s.destination_city}"].append(s)
        if s.driver_name:
            drivers[(s.driver_id, s.driver_name)].append(s)

    revenue = sum((s.rate_amount or Decimal(0) for s in delivered), Decimal(0))
    revenue_prev = sum((s.rate_amount or Decimal(0) for s in prev_delivered), Decimal(0))
    miles = sum(s.distance_mi for s in delivered)
    transit = [
        (s.eta - s.pickup_window_start).total_seconds() / 60
        for s in delivered
        if s.eta and s.eta > s.pickup_window_start
    ]
    names = await customer_names(session, t, set(by_customer))
    vehicles_total = len(await fleet.list_vehicles(session, t))
    used = len({s.vehicle_id for s in delivered if s.vehicle_id})
    failed = sum(1 for s in cur if s.status == S.FAILED)
    late = sum(1 for s in delivered if s.delay_minutes > 0)
    delay_mix = Counter()
    for s in delivered:
        if s.delay_minutes > 0:
            delay_mix["Under 30 min late" if s.delay_minutes < 30 else "30+ min late"] += 1
    if failed:
        delay_mix["Failed delivery"] = failed

    def on_time(ss):
        return _rate(sum(s.delay_minutes == 0 for s in ss), len(ss))

    return AnalyticsOut(
        days=days,
        start=start,
        end=end,
        delivered=len(delivered),
        on_time_rate=on_time(delivered),
        on_time_rate_prev=on_time(prev_delivered),
        revenue=revenue,
        revenue_prev=revenue_prev,
        revenue_per_shipment=round(revenue / len(delivered), 2) if delivered else None,
        revenue_per_mile=round(revenue / miles, 2) if miles else None,
        avg_transit_minutes=round(sum(transit) / len(transit)) if transit else None,
        exceptions_per_100=round((failed + late) / len(cur) * 100, 1) if cur else None,
        fleet_utilization=round(used / vehicles_total, 3) if vehicles_total else None,
        series=list(series.values()),
        by_customer=sorted(
            (
                CustomerRevenue(
                    customer_id=cid,
                    name=names.get(cid, ""),
                    revenue=sum((s.rate_amount or Decimal(0) for s in ss), Decimal(0)),
                    shipments=len(ss),
                )
                for cid, ss in by_customer.items()
            ),
            key=lambda c: c.revenue,
            reverse=True,
        )[:8],
        lanes=sorted(
            (
                LaneStat(
                    lane=lane,
                    shipments=len(ss),
                    on_time_rate=on_time(ss),
                    avg_delay_minutes=round(sum(s.delay_minutes for s in ss) / len(ss), 1),
                )
                for lane, ss in lanes.items()
            ),
            key=lambda x: x.shipments,
            reverse=True,
        )[:8],
        drivers=sorted(
            (
                DriverStat(driver_id=did, name=name, deliveries=len(ss), on_time_rate=on_time(ss))
                for (did, name), ss in drivers.items()
            ),
            key=lambda x: x.deliveries,
            reverse=True,
        )[:10],
        delay_mix=dict(delay_mix),
    )
