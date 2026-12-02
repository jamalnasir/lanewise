"""Route plans: stops, timing with real road travel times, optimization, apply, manifest."""

import csv
import io
import logging
import math
import re
import uuid
from dataclasses import dataclass
from datetime import date, time

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.db import utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.modules.routeplans import optimizer
from app.modules.routeplans.models import PlanStatus, RoutePlan, RouteStop

log = logging.getLogger(__name__)
MILES = 1609.344
# Tests replace this with a client on a fake OSRM server.
HTTP: httpx.AsyncClient | None = None


def minutes(t: time) -> float:
    return t.hour * 60 + t.minute


def clock(m: float) -> str:
    """Minutes after midnight -> '07:24' (24h; the web formats it)."""
    m = int(round(m))
    return f"{(m // 60) % 24:02d}:{m % 60:02d}"


@dataclass(frozen=True)
class Matrix:
    durations: list[list[float]]
    distances: list[list[float]]
    roads: bool  # False: straight-line estimate (routing engine off or unreachable)


def _haversine_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    lng1, lat1, lng2, lat2 = map(math.radians, (*a, *b))
    h = (
        math.sin((lat2 - lat1) / 2) ** 2
        + math.cos(lat1) * math.cos(lat2) * math.sin((lng2 - lng1) / 2) ** 2
    )
    return 6_371_000 * 2 * math.asin(math.sqrt(h))


def _estimate(points: list[tuple[float, float]]) -> Matrix:
    """Without a routing engine: straight line x 1.3 for roads, at 35 mph."""
    dist = [[_haversine_m(a, b) * 1.3 for b in points] for a in points]
    return Matrix([[d / (35 * MILES / 3600) for d in row] for row in dist], dist, roads=False)


async def travel_matrix(points: list[tuple[float, float]]) -> Matrix:
    """Seconds and metres between every pair of [lng, lat] points (OSRM table service)."""
    base = get_settings().routing_url
    if not base:
        return _estimate(points)
    coords = ";".join(f"{lng:.6f},{lat:.6f}" for lng, lat in points)
    client = HTTP or httpx.AsyncClient(timeout=httpx.Timeout(10.0, connect=2.0))
    try:
        resp = await client.get(
            f"{base.rstrip('/')}/table/v1/driving/{coords}",
            params={"annotations": "duration,distance"},
        )
        data = resp.json() if resp.status_code == 200 else {}
    except (httpx.HTTPError, ValueError) as exc:
        log.warning("routing engine unreachable for a travel matrix: %s", exc)
        data = {}
    finally:
        if HTTP is None:
            await client.aclose()
    if data.get("code") != "Ok" or not data.get("durations"):
        return _estimate(points)
    fallback = _estimate(points)
    dur = [
        [v if v is not None else fallback.durations[i][j] for j, v in enumerate(row)]
        for i, row in enumerate(data["durations"])
    ]
    dist = [
        [v if v is not None else fallback.distances[i][j] for j, v in enumerate(row)]
        for i, row in enumerate(data["distances"])
    ]
    return Matrix(dur, dist, roads=True)


# ---------------------------------------------------------------- views


@dataclass(frozen=True)
class Metrics:
    distance_mi: float
    drive_minutes: float
    fuel_cost: float
    co2_kg: float
    in_window: int
    stops: int
    finish: str


@dataclass(frozen=True)
class StopTiming:
    stop: RouteStop
    position: int
    eta: str
    late_minutes: float


@dataclass(frozen=True)
class PlanView:
    plan: RoutePlan
    current: list[StopTiming]
    current_metrics: Metrics
    suggested: list[StopTiming] | None
    suggested_metrics: Metrics | None
    reason: str
    moves: dict[uuid.UUID, int]  # stop id -> positions moved earlier (+) or later (-)
    roads: bool


def _metrics(e: optimizer.Evaluation) -> Metrics:
    s = get_settings()
    miles = e.distance_m / MILES
    return Metrics(
        distance_mi=round(miles, 1),
        drive_minutes=round(e.drive_seconds / 60),
        fuel_cost=round(miles * s.fuel_cost_per_mile, 2),
        co2_kg=round(miles * s.co2_kg_per_mile),
        in_window=e.in_window,
        stops=len(e.order),
        finish=clock(e.finish),
    )


def _timings(stops: list[RouteStop], e: optimizer.Evaluation) -> list[StopTiming]:
    return [
        StopTiming(stops[i], n, clock(v.arrive), round(v.late_minutes))
        for n, (i, v) in enumerate(zip(e.order, e.visits, strict=True), start=1)
    ]


def _specs(stops: list[RouteStop]) -> list[optimizer.StopSpec]:
    return [
        optimizer.StopSpec(minutes(s.window_start), minutes(s.window_end), s.service_minutes)
        for s in stops
    ]


def _reason(stops: list[RouteStop], cur: optimizer.Evaluation, best: optimizer.Evaluation) -> str:
    parts = []
    fixed = [
        stops[i].name
        for i, v in zip(cur.order, cur.visits, strict=True)
        if not v.in_window and best.visits[best.order.index(i)].in_window
    ]
    if fixed:
        parts.append(
            f"{', '.join(fixed[:3])}{' and others' if len(fixed) > 3 else ''} "
            f"{'arrives' if len(fixed) == 1 else 'arrive'} inside the delivery window"
        )
    saved_mi = (cur.distance_m - best.distance_m) / MILES
    saved_min = (cur.drive_seconds - best.drive_seconds) / 60
    if saved_mi >= 0.1 or saved_min >= 1:
        parts.append(f"the drive is {saved_mi:.1f} mi and {saved_min:.0f} min shorter")
    swaps = [
        stops[i].name.split(" · ")[-1] for n, i in enumerate(best.order) if cur.order.index(i) != n
    ]
    lead = f"Reordering {', '.join(swaps[:4])}{'…' if len(swaps) > 4 else ''}: " if swaps else ""
    if not parts:
        return ""
    text = lead + "; ".join(parts) + "."
    return text[0].upper() + text[1:]


async def view(plan: RoutePlan, preview_order: list[str] | None = None) -> PlanView:
    """The plan's current order and, when there is one, a proposed order with its numbers. The
    proposal is the saved one (from Optimize), else `preview_order` (e.g. the Route agent's open
    suggestion), which is only shown, never saved."""
    stops = list(plan.stops)
    if not stops:
        empty = Metrics(0, 0, 0, 0, 0, 0, clock(minutes(plan.depart_time)))
        return PlanView(plan, [], empty, None, None, "", {}, roads=False)
    points = [(plan.depot_lng, plan.depot_lat)] + [(s.lng, s.lat) for s in stops]
    m = await travel_matrix(points)
    specs = _specs(stops)
    depart = minutes(plan.depart_time)
    current = optimizer.evaluate(list(range(len(stops))), specs, m.durations, m.distances, depart)
    suggested = suggested_metrics = None
    reason = ""
    moves: dict[uuid.UUID, int] = {}
    proposal = plan.suggested_order or preview_order
    if proposal:
        index = {str(s.id): i for i, s in enumerate(stops)}
        order = [index[x] for x in proposal if x in index]
        if sorted(order) == list(range(len(stops))) and order != list(range(len(stops))):
            best = optimizer.evaluate(order, specs, m.durations, m.distances, depart)
            suggested = _timings(stops, best)
            suggested_metrics = _metrics(best)
            reason = _reason(stops, current, best)
            moves = {stops[i].id: i - n for n, i in enumerate(order)}
    return PlanView(
        plan,
        _timings(stops, current),
        _metrics(current),
        suggested,
        suggested_metrics,
        reason,
        moves,
        roads=m.roads,
    )


# ---------------------------------------------------------------- CRUD


async def list_plans(
    session: AsyncSession, tenant_id: uuid.UUID, start: date, end: date
) -> list[RoutePlan]:
    return list(
        await session.scalars(
            select(RoutePlan)
            .where(
                RoutePlan.tenant_id == tenant_id,
                RoutePlan.plan_date >= start,
                RoutePlan.plan_date <= end,
            )
            .order_by(RoutePlan.plan_date, RoutePlan.depart_time, RoutePlan.code)
        )
    )


async def get_plan(session: AsyncSession, tenant_id: uuid.UUID, plan_id: uuid.UUID) -> RoutePlan:
    p = await session.scalar(
        select(RoutePlan).where(RoutePlan.tenant_id == tenant_id, RoutePlan.id == plan_id)
    )
    if p is None:
        raise NotFound("Route plan not found")
    return p


async def _next_code(session: AsyncSession, tenant_id: uuid.UUID) -> str:
    codes = await session.scalars(select(RoutePlan.code).where(RoutePlan.tenant_id == tenant_id))
    numbers = [int(m.group(1)) for c in codes if (m := re.search(r"(\d+)$", c or ""))]
    return f"R-{max(numbers, default=1000) + 1}"


def _stop(tenant_id: uuid.UUID, position: int, data: dict) -> RouteStop:
    if data["window_end"] <= data["window_start"]:
        raise DomainError(f"{data['name']}: the window must end after it starts")
    return RouteStop(tenant_id=tenant_id, position=position, **data)


async def create_plan(session: AsyncSession, tenant_id: uuid.UUID, data: dict) -> RoutePlan:
    stops = data.pop("stops")
    plan = RoutePlan(tenant_id=tenant_id, code=await _next_code(session, tenant_id), **data)
    plan.stops = [_stop(tenant_id, n, s) for n, s in enumerate(stops, start=1)]
    session.add(plan)
    await session.flush()
    record_event(session, tenant_id, "route_plan.created", str(plan.id), {"code": plan.code})
    await session.commit()
    await session.refresh(plan, ["stops"])
    return plan


async def update_plan(
    session: AsyncSession, tenant_id: uuid.UUID, plan: RoutePlan, data: dict
) -> RoutePlan:
    timing = {"depart_time", "depot_lat", "depot_lng"} & data.keys()
    for k, v in data.items():
        setattr(plan, k, v)
    if timing:
        plan.suggested_order = None  # the proposal was for the old timing
    record_event(session, tenant_id, "route_plan.updated", str(plan.id), {"fields": sorted(data)})
    await session.commit()
    return plan


async def replace_stops(
    session: AsyncSession, tenant_id: uuid.UUID, plan: RoutePlan, stops: list[dict]
) -> RoutePlan:
    """Edit stops: the list in its new order (existing stops keep their id)."""
    existing = {s.id: s for s in plan.stops}
    new = []
    for n, data in enumerate(stops, start=1):
        sid = data.pop("id", None)
        if sid and sid in existing:
            s = existing.pop(sid)
            if data["window_end"] <= data["window_start"]:
                raise DomainError(f"{data['name']}: the window must end after it starts")
            for k, v in data.items():
                setattr(s, k, v)
            s.position = n
        else:
            s = _stop(tenant_id, n, data)
        new.append(s)
    plan.stops = new
    plan.suggested_order = None
    record_event(session, tenant_id, "route_plan.stops_changed", str(plan.id), {"stops": len(new)})
    await session.commit()
    await session.refresh(plan, ["stops"])
    return plan


@dataclass(frozen=True)
class Proposal:
    """The plan's current order and the best order the optimizer finds, without saving."""

    stops: list[RouteStop]  # in the current order
    current: optimizer.Evaluation
    best: optimizer.Evaluation
    roads: bool

    @property
    def changed(self) -> bool:
        return list(self.best.order) != list(range(len(self.stops)))

    @property
    def order(self) -> list[str]:
        """Stop ids in the best order (what `suggested_order` holds)."""
        return [str(self.stops[i].id) for i in self.best.order]


async def best_order(plan: RoutePlan) -> Proposal:
    stops = list(plan.stops)
    if len(stops) < 2:
        raise DomainError("A route needs at least two stops to optimize")
    points = [(plan.depot_lng, plan.depot_lat)] + [(s.lng, s.lat) for s in stops]
    m = await travel_matrix(points)
    specs, depart = _specs(stops), minutes(plan.depart_time)
    current = optimizer.evaluate(list(range(len(stops))), specs, m.durations, m.distances, depart)
    best = optimizer.optimize(list(range(len(stops))), specs, m.durations, m.distances, depart)
    return Proposal(stops, current, best, m.roads)


async def optimize(session: AsyncSession, tenant_id: uuid.UUID, plan: RoutePlan) -> RoutePlan:
    p = await best_order(plan)
    # None: the current order is already the best found.
    plan.suggested_order = p.order if p.changed else None
    plan.suggested_at = utcnow()
    await session.commit()
    return plan


async def apply_suggestion(
    session: AsyncSession, tenant_id: uuid.UUID, plan: RoutePlan
) -> RoutePlan:
    if not plan.suggested_order:
        raise DomainError("There's no proposed order to apply")
    position = {sid: n for n, sid in enumerate(plan.suggested_order, start=1)}
    for s in plan.stops:
        s.position = position.get(str(s.id), len(position) + s.position)
    plan.suggested_order = None
    record_event(session, tenant_id, "route_plan.optimized", str(plan.id), {"code": plan.code})
    await session.commit()
    await session.refresh(plan, ["stops"])
    return plan


async def dismiss_suggestion(
    session: AsyncSession, tenant_id: uuid.UUID, plan: RoutePlan
) -> RoutePlan:
    plan.suggested_order = None
    await session.commit()
    return plan


async def delete_plan(session: AsyncSession, tenant_id: uuid.UUID, plan: RoutePlan) -> None:
    if plan.status in (PlanStatus.DISPATCHED, PlanStatus.COMPLETED):
        raise DomainError(f"{plan.code} is {plan.status}; it can't be deleted")
    await session.delete(plan)
    record_event(session, tenant_id, "route_plan.deleted", str(plan.id), {"code": plan.code})
    await session.commit()


def manifest_csv(v: PlanView, driver: str, vehicle: str) -> str:
    out = io.StringIO()
    w = csv.writer(out, lineterminator="\r\n")
    p = v.plan
    w.writerow(
        [
            f"{p.code} · {p.name}",
            p.plan_date.isoformat(),
            f"Departs {clock(minutes(p.depart_time))}",
        ]
    )
    w.writerow(["Driver", driver or "Unassigned", "Vehicle", vehicle or "—"])
    w.writerow([])
    w.writerow(
        ["Stop", "ETA", "Name", "Address", "City", "Window", "Service min", "Late min", "Notes"]
    )
    w.writerow([0, clock(minutes(p.depart_time)), p.depot_name, "", "", "", "", "", "Depart"])
    for t in v.current:
        s = t.stop
        w.writerow(
            [
                t.position,
                t.eta,
                s.name,
                s.address,
                s.city,
                f"{clock(minutes(s.window_start))}-{clock(minutes(s.window_end))}",
                s.service_minutes,
                int(t.late_minutes),
                s.notes,
            ]
        )
    m = v.current_metrics
    w.writerow(["", m.finish, f"Return to {p.depot_name}", "", "", "", "", "", ""])
    w.writerow([])
    w.writerow(
        [
            "Distance mi",
            m.distance_mi,
            "Drive min",
            m.drive_minutes,
            "Stops in window",
            f"{m.in_window} of {m.stops}",
        ]
    )
    return "﻿" + out.getvalue()
