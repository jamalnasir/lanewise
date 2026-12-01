"""Exceptions (everything that needs a person, in one list) and analytics, read from the
operational tables. At scale these become projections fed by domain events."""

import uuid
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session
from app.modules.crm.queries import customer_names
from app.modules.fleet import service as fleet
from app.modules.orders.models import ChannelOrder, FulfillmentStatus, ShopifyStore
from app.modules.returns.models import ReturnRequest, ReturnStatus
from app.modules.shipments.models import RiskLevel, Shipment
from app.modules.shipments.models import ShipmentStatus as S
from app.modules.shipments.state import ACTIVE_STATUSES

router = APIRouter(tags=["insights"])

Severity = Literal["critical", "high", "medium", "low"]
SEVERITY_RANK = {"critical": 0, "high": 1, "medium": 2, "low": 3}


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
    ]
    severity: Severity
    title: str
    detail: str
    impact: str
    href: str
    ref: str  # shipment number, store, vehicle code...
    owner: str
    occurred_at: datetime | None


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


@router.get("/v1/exceptions", response_model=ExceptionsOut)
async def exceptions(
    severity: Severity | None = None,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    out = await collect_exceptions(session, tenant.tenant_id)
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
    for s in shipments:
        href = f"/shipments/{s.id}"
        who = names.get(s.customer_id, "")
        lane = f"{s.origin_city} → {s.destination_city}"
        if s.status == S.FAILED:
            items.append(
                ExceptionOut(
                    id=f"failed:{s.id}",
                    kind="failed_delivery",
                    severity="critical",
                    title=" · ".join(x for x in ("Failed delivery", s.status_note.lower()) if x),
                    detail=f"{who} · {lane}",
                    impact="Redelivery needed",
                    href=href,
                    ref=s.number,
                    owner=s.driver_name,
                    occurred_at=s.updated_at,
                )
            )
            value_at_risk += s.rate_amount or 0
        elif s.delay_minutes > 0:
            late_total += s.delay_minutes
            items.append(
                ExceptionOut(
                    id=f"late:{s.id}",
                    kind="late",
                    severity="high" if s.delay_minutes >= 30 else "medium",
                    title=f"Running {s.delay_minutes} min late",
                    detail=f"{who} · {lane}{' · ' + s.route_label if s.route_label else ''}",
                    impact=f"+{s.delay_minutes} min vs plan",
                    href=href,
                    ref=s.number,
                    owner=s.driver_name,
                    occurred_at=s.updated_at,
                )
            )
            value_at_risk += s.rate_amount or 0
        elif s.risk_level != RiskLevel.LOW:
            items.append(
                ExceptionOut(
                    id=f"risk:{s.id}",
                    kind="at_risk",
                    severity="high" if s.risk_level == RiskLevel.HIGH else "medium",
                    title="May miss its delivery window",
                    detail=f"{who} · {lane}",
                    impact=f"{s.risk_level} risk",
                    href=href,
                    ref=s.number,
                    owner=s.driver_name,
                    occurred_at=s.updated_at,
                )
            )
        if (
            s.status == S.BOOKED
            and not s.driver_name
            and s.pickup_window_start <= now + timedelta(hours=24)
        ):
            items.append(
                ExceptionOut(
                    id=f"unassigned:{s.id}",
                    kind="unassigned",
                    severity="medium",
                    title="No driver for a pickup within 24 h",
                    detail=f"{who} · {lane}",
                    impact="Pickup may be missed",
                    href=f"/dispatch?selected={s.id}",
                    ref=s.number,
                    owner="",
                    occurred_at=s.created_at,
                )
            )
    for store in await session.scalars(
        select(ShopifyStore).where(ShopifyStore.tenant_id == t, ShopifyStore.is_active.is_(True))
    ):
        if store.last_error:
            items.append(
                ExceptionOut(
                    id=f"store:{store.id}",
                    kind="store_sync",
                    severity="high",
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
        items.append(
            ExceptionOut(
                id=f"fulfil:{o.id}",
                kind="tracking_update",
                severity="high",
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
        items.append(
            ExceptionOut(
                id=f"return:{r.id}",
                kind="return_request",
                severity="low",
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
        if alerts:
            sev: Severity = (
                "high" if any("overdue" in a or "Out of service" in a for a in alerts) else "medium"
            )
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
        if alerts:
            items.append(
                ExceptionOut(
                    id=f"driver:{d.id}",
                    kind="driver_document",
                    severity="high" if any("expired" in a for a in alerts) else "low",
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
