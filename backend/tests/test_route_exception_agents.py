"""Route agent (faster stop orders), exception agent (rebook failed deliveries, escalate critical
exceptions) and the operations analyst's daily on-time report."""

import re
import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, update

from app.core.db import open_tenant_session, tenant_db_name
from app.core.outbox import OutboxEvent
from app.modules.ai import agents
from app.modules.routeplans.models import RoutePlan
from app.modules.shipments.models import Shipment, ShipmentEvent, ShipmentStatus
from app.modules.workspace.service import get_profile
from tests.conftest import shipment_payload

DEPOT = {"name": "Oakland DC", "lat": 37.8044, "lng": -122.2711}
# Out of order (Vallejo before Berkeley) with wide windows: the optimizer only saves drive time.
STOPS = [
    ("Northgate · Vallejo", 38.1041, -122.2566),
    ("Vantage · Berkeley", 37.8715, -122.2727),
    ("Meridian · Martinez", 38.0194, -122.1341),
    ("Harborline · Emeryville", 37.8313, -122.2852),
]


async def _tenant(client: AsyncClient) -> uuid.UUID:
    return uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])


async def _company(client: AsyncClient, **fields) -> uuid.UUID:
    """The company in UTC, Monday to Friday, opening at 05:00 (unless changed)."""
    t = await _tenant(client)
    async with open_tenant_session(tenant_db_name(t)) as session:
        profile = await get_profile(session, t)
        profile.time_zone = "UTC"
        profile.operating_days = ["mon", "tue", "wed", "thu", "fri"]
        profile.opens_at = "05:00"
        for k, v in fields.items():
            setattr(profile, k, v)
        await session.commit()
    return t


async def _plan(client: AsyncClient, day: date) -> dict:
    stops = [
        {"name": n, "lat": lat, "lng": lng, "window_start": "06:00", "window_end": "18:00"}
        for n, lat, lng in STOPS
    ]
    resp = await client.post(
        "/v1/route-plans",
        json={
            "name": "East Bay loop",
            "plan_date": day.isoformat(),
            "depart_time": "07:00",
            "depot": DEPOT,
            "stops": stops,
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


async def _suggestions(client: AsyncClient, agent: str) -> list[dict]:
    resp = await client.get("/v1/agents/suggestions", params={"agent": agent, "status": "all"})
    return resp.json()["items"]


async def _guard(client: AsyncClient, agent: str, key: str, enabled: bool, value) -> None:
    resp = await client.put(
        f"/v1/agents/{agent}",
        json={"guardrails": {key: {"enabled": enabled, "value": str(value)}}},
    )
    assert resp.status_code == 200, resp.text


async def _policy(client: AsyncClient, **capability_max) -> int:
    current = (await client.get("/v1/ai/policy")).json()
    body = {
        "default_level": current["default_level"],
        "capability_max": {
            **{c["kind"]: c["max_level"] for c in current["capabilities"]},
            **capability_max,
        },
        "approvers": {},
        "require_dismiss_reason": False,
        "explain_recommendations": True,
        "paused": False,
    }
    return (await client.put("/v1/ai/policy", json=body)).status_code


async def _failed_delivery(client: AsyncClient) -> dict:
    c = (await client.post("/v1/customers", json={"name": "Harbor Goods"})).json()
    s = (await client.post("/v1/shipments", json=shipment_payload(c["id"]))).json()
    for st in ("assigned", "picked_up", "failed"):
        await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
    return s


async def _outbox_count(t: uuid.UUID) -> int:
    async with open_tenant_session(tenant_db_name(t)) as session:
        return await session.scalar(select(func.count()).select_from(OutboxEvent)) or 0


# ---------------------------------------------------------------- route agent


async def test_route_agent_needs_the_minimum_saving_and_approval_applies_the_order(
    client: AsyncClient,
):
    await _company(client)
    plan = await _plan(client, datetime.now(UTC).date() + timedelta(days=1))
    names = [s["name"] for s in plan["current"]]

    preview = (await client.post("/v1/agents/route/test-run")).json()["items"]
    assert len(preview) == 1 and preview[0]["kind"] == "resequence_route"
    saved = int(re.search(r"saves (\d+) min", preview[0]["title"])[1])
    assert saved >= 10 and preview[0]["ref"] == plan["code"]
    assert preview[0]["href"] == f"/routes?plan={plan['id']}"
    assert "Late stops: 0 now, 0 with the new order" in preview[0]["body"]

    # One minute more than the optimizer can save: nothing to propose.
    await _guard(client, "route", "min_saving_minutes", True, saved + 1)
    assert (await client.post("/v1/agents/route/test-run")).json()["items"] == []
    await _guard(client, "route", "min_saving_minutes", True, saved)
    run = (await client.post("/v1/agents/run", params={"agent": "route"})).json()
    assert run["created"] == 1, run
    sug = (await _suggestions(client, "route"))[0]
    assert sug["title"] == f"Re-order {plan['code']} · saves {saved} min"
    assert sug["action"]["type"] == "resequence_route" and sug["level"] == "approve_first"

    # While it's open, the plan shows the agent's order as its proposal, without saving it.
    shown = (await client.get(f"/v1/route-plans/{plan['id']}")).json()
    assert [s["id"] for s in shown["proposed"]] == sug["action"]["order"]
    assert shown["proposed_metrics"]["drive_minutes"] < shown["current_metrics"]["drive_minutes"]
    assert not shown["has_proposal"]  # nothing saved on the plan itself
    assert [s["name"] for s in shown["current"]] == names

    ok = await client.post(f"/v1/agents/suggestions/{sug['id']}/approve")
    assert ok.status_code == 200, ok.text
    after = (await client.get(f"/v1/route-plans/{plan['id']}")).json()
    by_id = {s["id"]: s["name"] for s in plan["current"]}
    assert [s["name"] for s in after["current"]] == [by_id[i] for i in sug["action"]["order"]]
    assert [s["name"] for s in after["current"]] != names
    assert after["current_metrics"]["drive_minutes"] < plan["current_metrics"]["drive_minutes"]
    audit = (await client.get("/v1/audit", params={"category": "dispatch"})).json()["items"]
    assert any(i["action"] == "Optimized a route plan" for i in audit)
    # Now in the best order: nothing more to suggest.
    assert (await client.post("/v1/agents/run", params={"agent": "route"})).json()["created"] == 0


async def test_route_proposal_fails_safely_when_the_plan_changed(client: AsyncClient):
    await _company(client)
    plan = await _plan(client, datetime.now(UTC).date() + timedelta(days=1))
    await client.post("/v1/agents/run", params={"agent": "route"})
    sug = (await _suggestions(client, "route"))[0]
    await client.patch(f"/v1/route-plans/{plan['id']}", json={"depart_time": "08:00"})
    resp = await client.post(f"/v1/agents/suggestions/{sug['id']}/approve")
    assert resp.status_code == 400 and "has changed" in resp.text


async def test_route_agent_skips_plans_that_left_or_are_later(client: AsyncClient):
    await _company(client)
    today = datetime.now(UTC).date()
    await _plan(client, today + timedelta(days=3))  # not today or tomorrow
    gone = await _plan(client, today + timedelta(days=1))
    await client.patch(f"/v1/route-plans/{gone['id']}", json={"status": "dispatched"})
    assert (await client.post("/v1/agents/route/test-run")).json()["items"] == []


async def test_route_level_caps(client: AsyncClient):
    await _company(client)
    plan = await _plan(client, datetime.now(UTC).date() + timedelta(days=1))
    # Recommended maximum is "approve first"; the workspace can allow autonomous.
    refused = await client.put(
        "/v1/agents/route", json={"levels": {"resequence_route": "autonomous"}}
    )
    assert refused.status_code == 400 and "workspace policy" in refused.text
    assert await _policy(client, resequence_route="autonomous") == 200
    ok = await client.put("/v1/agents/route", json={"levels": {"resequence_route": "autonomous"}})
    assert ok.status_code == 200, ok.text
    run = (await client.post("/v1/agents/run", params={"agent": "route"})).json()
    assert run["created"] == 1 and run["auto_approved"] == 1, run
    sug = (await _suggestions(client, "route"))[0]
    assert sug["automatic"] is True and sug["resolved_by"] == "Route agent · automatic"
    after = (await client.get(f"/v1/route-plans/{plan['id']}")).json()
    assert [s["id"] for s in after["current"]] == sug["action"]["order"]


# ---------------------------------------------------------------- exception agent


async def test_rebook_moves_the_window_and_status_and_records_it(client: AsyncClient):
    await _company(client)
    s = await _failed_delivery(client)
    run = (await client.post("/v1/agents/run", params={"agent": "exception"})).json()
    assert run["created"] >= 1, run
    sug = next(x for x in await _suggestions(client, "exception") if x["kind"] == "rebook_delivery")
    assert sug["ref"] == s["number"] and sug["level"] == "approve_first"
    # The next operating day (Monday to Friday), at the original window's time of day.
    day = datetime.now(UTC).date() + timedelta(days=1)
    while day.weekday() >= 5:
        day += timedelta(days=1)
    start = datetime.fromisoformat(sug["action"]["window_start"])
    end = datetime.fromisoformat(sug["action"]["window_end"])
    assert start.date() == day and (start.hour, start.minute) == (13, 0)
    assert end - start == timedelta(hours=2)
    assert sug["title"] == f"Rebook {s['number']} for {day:%a} {day.day} {day:%b}"
    assert "failed at Store 12, San Jose, just now" in sug["body"]

    ok = await client.post(f"/v1/agents/suggestions/{sug['id']}/approve")
    assert ok.status_code == 200, ok.text
    after = (await client.get(f"/v1/shipments/{s['id']}")).json()
    assert after["status"] == "booked"  # it had no driver
    assert datetime.fromisoformat(after["delivery_window_start"]) == start
    assert datetime.fromisoformat(after["delivery_window_end"]) == end
    # The pickup window moved by the same amount.
    moved = start - datetime.fromisoformat(s["delivery_window_start"])
    assert datetime.fromisoformat(after["pickup_window_start"]) == (
        datetime.fromisoformat(s["pickup_window_start"]) + moved
    )
    t = await _tenant(client)
    async with open_tenant_session(tenant_db_name(t)) as session:
        events = list(
            await session.scalars(
                select(ShipmentEvent).where(ShipmentEvent.shipment_id == uuid.UUID(s["id"]))
            )
        )
    assert any(e.description.startswith("Rebooked for ") for e in events)
    audit = (await client.get("/v1/audit", params={"category": "shipments"})).json()["items"]
    assert any(i["action"] == "Rebooked a failed delivery" for i in audit)
    # Rebooked: the rebook proposal is gone, and approving twice fails.
    assert (await client.post(f"/v1/agents/suggestions/{sug['id']}/approve")).status_code == 400


async def test_rebook_goes_back_to_assigned_with_a_driver(client: AsyncClient, customer_id: str):
    await _company(client)
    d = (
        await client.post("/v1/drivers", json={"name": "Ana Local", "skip_onboarding": True})
    ).json()
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    resp = await client.put(f"/v1/shipments/{s['id']}/assignment", json={"driver_id": d["id"]})
    assert resp.status_code == 200 and resp.json()["status"] == "assigned", resp.text
    for st in ("picked_up", "failed"):
        await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
    await _guard(client, "exception", "rebook_days", True, 2)
    await client.post("/v1/agents/run", params={"agent": "exception"})
    sug = next(x for x in await _suggestions(client, "exception") if x["kind"] == "rebook_delivery")
    assert "2 operating days ahead" in sug["body"] and "with Ana Local" in sug["body"]
    await client.post(f"/v1/agents/suggestions/{sug['id']}/approve")
    after = (await client.get(f"/v1/shipments/{s['id']}")).json()
    assert after["status"] == "assigned" and after["driver_id"] == d["id"]


async def test_rebook_is_never_autonomous(client: AsyncClient):
    assert await _policy(client, rebook_delivery="autonomous") == 400
    refused = await client.put(
        "/v1/agents/exception", json={"levels": {"rebook_delivery": "autonomous"}}
    )
    assert refused.status_code == 400


async def test_escalation_waits_for_the_guardrail_and_posts_once(client: AsyncClient):
    t = await _company(client)
    s = await _failed_delivery(client)

    def escalations(items: list[dict]) -> list[dict]:
        return [x for x in items if x["kind"] == "escalate_exception"]

    # Just failed: under the 30 minute default.
    preview = (await client.post("/v1/agents/exception/test-run")).json()["items"]
    assert escalations(preview) == []
    async with open_tenant_session(tenant_db_name(t)) as session:
        await session.execute(
            update(ShipmentEvent)
            .where(
                ShipmentEvent.shipment_id == uuid.UUID(s["id"]),
                ShipmentEvent.status == ShipmentStatus.FAILED,
            )
            .values(occurred_at=datetime.now(UTC) - timedelta(minutes=45))
        )
        await session.commit()
    await _guard(client, "exception", "escalate_minutes", True, 60)
    preview = (await client.post("/v1/agents/exception/test-run")).json()["items"]
    assert escalations(preview) == []
    await _guard(client, "exception", "escalate_minutes", True, 30)
    await client.post("/v1/agents/run", params={"agent": "exception"})
    posted = escalations(await _suggestions(client, "exception"))
    assert len(posted) == 1 and posted[0]["ref"] == s["number"]
    assert posted[0]["action"] == {}  # information only
    assert "open 45 min" in posted[0]["title"] and "past the 30 min" in posted[0]["body"]
    # Still open: not posted again.
    again = (await client.post("/v1/agents/run", params={"agent": "exception"})).json()
    assert again["created"] == 0
    assert len(escalations(await _suggestions(client, "exception"))) == 1

    # The workspace can let it post on its own: it is acknowledged straight away, still once.
    await client.put("/v1/agents/exception", json={"levels": {"escalate_exception": "autonomous"}})
    later = await _failed_delivery(client)
    async with open_tenant_session(tenant_db_name(t)) as session:
        await session.execute(
            update(ShipmentEvent)
            .where(
                ShipmentEvent.shipment_id == uuid.UUID(later["id"]),
                ShipmentEvent.status == ShipmentStatus.FAILED,
            )
            .values(occurred_at=datetime.now(UTC) - timedelta(minutes=90))
        )
        await session.commit()
    run = (await client.post("/v1/agents/run", params={"agent": "exception"})).json()
    assert run["auto_approved"] == 1, run
    assert (await client.post("/v1/agents/run", params={"agent": "exception"})).json()[
        "created"
    ] == 0


# ---------------------------------------------------------------- operations analyst


@pytest.fixture
def clock(monkeypatch):
    """Sets the agents' clock."""

    def set_to(when: datetime) -> None:
        monkeypatch.setattr(agents, "utcnow", lambda: when)

    return set_to


async def _delivered(client: AsyncClient, customer_id: str, day: date, late: int = 0) -> None:
    start = datetime(day.year, day.month, day.day, 10, tzinfo=UTC)
    body = shipment_payload(customer_id)
    body["pickup"]["window_start"] = (start - timedelta(hours=4)).isoformat()
    body["pickup"]["window_end"] = (start - timedelta(hours=3)).isoformat()
    body["delivery"]["window_start"] = start.isoformat()
    body["delivery"]["window_end"] = (start + timedelta(hours=2)).isoformat()
    s = (await client.post("/v1/shipments", json=body)).json()
    for st in ("assigned", "picked_up", "in_transit", "delivered"):
        await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
    if late:
        t = await _tenant(client)
        async with open_tenant_session(tenant_db_name(t)) as session:
            await session.execute(
                update(Shipment)
                .where(Shipment.id == uuid.UUID(s["id"]))
                .values(delay_minutes=late, destination_city="Fresno")
            )
            await session.commit()


async def test_daily_report_runs_once_a_day_after_opening(
    client: AsyncClient, customer_id: str, clock
):
    await _company(client, opens_at="06:30")
    today = datetime.now(UTC).date()
    yesterday = today - timedelta(days=1)
    await _delivered(client, customer_id, yesterday)
    await _delivered(client, customer_id, yesterday, late=25)
    await _delivered(client, customer_id, today - timedelta(days=3))

    def reports(items: list[dict]) -> list[dict]:
        return [x for x in items if x["kind"] == "daily_report"]

    clock(datetime(today.year, today.month, today.day, 6, 0, tzinfo=UTC))  # before opening
    await client.post("/v1/agents/run", params={"agent": "briefing"})
    assert reports(await _suggestions(client, "briefing")) == []

    clock(datetime(today.year, today.month, today.day, 9, 0, tzinfo=UTC))
    await client.post("/v1/agents/run", params={"agent": "briefing"})
    posted = reports(await _suggestions(client, "briefing"))
    assert len(posted) == 1
    r = posted[0]
    assert r["title"].endswith(": 50% on time") and r["impact"] == "50% on time"
    assert "2 deliveries, 1 on time (50%)" in r["body"]
    assert "50 points below the previous 7 days (100% across 1 deliveries)" in r["body"]
    assert "Oakland → Fresno: 1 late, 25 min on average" in r["body"]
    assert r["action"] == {} and r["agent_label"] == "Operations analyst"

    clock(datetime(today.year, today.month, today.day, 15, 0, tzinfo=UTC))
    await client.post("/v1/agents/run", params={"agent": "briefing"})
    assert len(reports(await _suggestions(client, "briefing"))) == 1


# ---------------------------------------------------------------- shared


async def test_test_run_saves_nothing_for_the_new_agents(client: AsyncClient):
    t = await _company(client)
    plan = await _plan(client, datetime.now(UTC).date() + timedelta(days=1))
    s = await _failed_delivery(client)
    before = await _outbox_count(t)
    route = (await client.post("/v1/agents/route/test-run")).json()
    exception = (await client.post("/v1/agents/exception/test-run")).json()
    assert [i["kind"] for i in route["items"]] == ["resequence_route"]
    assert "rebook_delivery" in [i["kind"] for i in exception["items"]]
    assert await _suggestions(client, "route") == []
    assert await _suggestions(client, "exception") == []
    assert await _outbox_count(t) == before
    assert (await client.get(f"/v1/shipments/{s['id']}")).json()["status"] == "failed"
    async with open_tenant_session(tenant_db_name(t)) as session:
        p = await session.get(RoutePlan, uuid.UUID(plan["id"]))
        assert p is not None and p.suggested_order is None


async def test_agents_listed_with_detail_pages(client: AsyncClient):
    overview = (await client.get("/v1/agents/overview")).json()
    ids = [a["id"] for a in overview["agents"]]
    assert ids[:6] == ["dispatch", "customer", "fleet", "route", "exception", "briefing"]
    assert ids[6:] == [
        "stock",
        "returns",
        "orders",
        "coldchain",
        "inbox",
        "account",
        "credit",
        "customs",
    ]
    labels = {a["id"]: a["label"] for a in overview["agents"]}
    assert labels["briefing"] == "Operations analyst" and labels["route"] == "Route agent"
    kinds = {c["kind"]: c for c in overview["capabilities"]}
    assert kinds["resequence_route"]["hard_max"] == "autonomous"
    assert kinds["rebook_delivery"]["hard_max"] == "approve_first"
    assert kinds["escalate_exception"]["info_only"] and kinds["daily_report"]["info_only"]
    for agent in ("route", "exception"):
        detail = (await client.get(f"/v1/agents/{agent}")).json()
        assert len(detail["days"]) == 30 and detail["guardrails"]
    route = (await client.get("/v1/agents/route")).json()
    keep = next(g for g in route["guardrails"] if g["key"] == "keep_windows")
    assert keep["kind"] == "switch" and keep["enabled"] is True
    policy = (await client.get("/v1/ai/policy")).json()
    assert [a["area"] for a in policy["approvers"]] == ["dispatch", "customer", "fleet"]
