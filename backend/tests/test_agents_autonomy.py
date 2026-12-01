"""Agent autonomy: levels, the workspace maximum, pause, guardrails, test runs, dismiss reasons,
the activity log and approver routing."""

import csv
import io
import uuid
from datetime import UTC, datetime, timedelta

from httpx import AsyncClient
from sqlalchemy import func, select

from app.core.db import open_tenant_session, tenant_db_name
from app.core.email import get_dev_mailbox
from app.core.outbox import OutboxEvent
from app.modules.ai import agents
from app.modules.ai.models import AgentSuggestion
from app.modules.workspace import notify
from app.modules.workspace.service import get_profile
from tests.conftest import shipment_payload


async def _tenant(client: AsyncClient) -> uuid.UUID:
    return uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])


async def _load(client: AsyncClient, customer_id: str, hours: float = 3) -> dict:
    start = datetime.now(UTC) + timedelta(hours=hours)
    body = shipment_payload(customer_id)
    body["pickup"]["window_start"] = start.isoformat()
    body["pickup"]["window_end"] = (start + timedelta(hours=1)).isoformat()
    body["delivery"]["window_start"] = (start + timedelta(hours=4)).isoformat()
    body["delivery"]["window_end"] = (start + timedelta(hours=6)).isoformat()
    return (await client.post("/v1/shipments", json=body)).json()


async def _driver(client: AsyncClient, name: str = "Ana Local") -> dict:
    body = {"name": name, "skip_onboarding": True, "home_base": "Oakland"}
    return (await client.post("/v1/drivers", json=body)).json()


async def _overdue_vehicle(client: AsyncClient, code: str = "V-3") -> dict:
    overdue = (datetime.now(UTC) - timedelta(days=2)).date().isoformat()
    return (
        await client.post("/v1/vehicles", json={"code": code, "next_service_on": overdue})
    ).json()


async def _suggestions(client: AsyncClient, agent: str, status: str = "all") -> list[dict]:
    resp = await client.get("/v1/agents/suggestions", params={"agent": agent, "status": status})
    return resp.json()["items"]


async def _policy(client: AsyncClient, **changes) -> dict:
    current = (await client.get("/v1/ai/policy")).json()
    body = {
        "default_level": current["default_level"],
        "capability_max": {c["kind"]: c["max_level"] for c in current["capabilities"]},
        "approvers": {},
        "require_dismiss_reason": current["require_dismiss_reason"],
        "explain_recommendations": current["explain_recommendations"],
        "paused": current["paused"],
    }
    for key, value in changes.items():
        if key == "capability_max":
            body["capability_max"] = {**body["capability_max"], **value}
        else:
            body[key] = value
    return (await client.put("/v1/ai/policy", json=body)).json()


async def _failed_delivery(client: AsyncClient) -> dict:
    c = (
        await client.post(
            "/v1/customers",
            json={
                "name": "Harbor Goods",
                "contacts": [
                    {"name": "Laura Bennett", "email": "laura@harbor.example", "is_primary": True}
                ],
            },
        )
    ).json()
    s = (await client.post("/v1/shipments", json=shipment_payload(c["id"]))).json()
    for st in ("assigned", "picked_up", "failed"):
        await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
    return s


async def test_observe_posts_information_only(client: AsyncClient, customer_id: str):
    await _load(client, customer_id)
    await _driver(client)
    resp = await client.put("/v1/agents/dispatch", json={"levels": {"assign_driver": "observe"}})
    assert resp.status_code == 200, resp.text
    cap = resp.json()["capabilities"][0]
    assert cap["level"] == "observe" and cap["overridden"] is True
    await client.post("/v1/agents/run", params={"agent": "dispatch"})
    sug = (await _suggestions(client, "dispatch"))[0]
    assert sug["action"] == {} and sug["level"] == "observe"
    assert sug["decision"] == "automatic" and sug["status"] == "open"
    overview = (await client.get("/v1/agents/overview")).json()
    assert overview["actions_today"] == 1 and overview["no_person_today"] == 1
    assert overview["awaiting"] == 0


async def test_autonomous_approves_itself_within_the_workspace_maximum(client: AsyncClient):
    v = await _overdue_vehicle(client)
    # The recommended maximum for shop bookings is "approve first".
    too_high = await client.put(
        "/v1/agents/fleet", json={"levels": {"vehicle_in_shop": "autonomous"}}
    )
    assert too_high.status_code == 400 and "workspace policy" in too_high.text
    # Driver assignments and customer emails can never be autonomous.
    refused = await client.put(
        "/v1/ai/policy",
        json={"capability_max": {"assign_driver": "autonomous"}},
    )
    assert refused.status_code == 400
    refused = await client.put(
        "/v1/ai/policy", json={"capability_max": {"email_customer": "autonomous"}}
    )
    assert refused.status_code == 400

    await _policy(client, capability_max={"vehicle_in_shop": "autonomous"})
    ok = await client.put("/v1/agents/fleet", json={"levels": {"vehicle_in_shop": "autonomous"}})
    assert ok.status_code == 200, ok.text
    run = (await client.post("/v1/agents/run", params={"agent": "fleet"})).json()
    assert run["created"] == 1 and run["auto_approved"] == 1, run
    sug = (await _suggestions(client, "fleet"))[0]
    assert sug["status"] == "approved" and sug["automatic"] is True
    assert sug["resolved_by"] == "Fleet agent · automatic"
    assert sug["decision_text"] == "Auto · policy" and sug["level"] == "autonomous"
    assert (await client.get(f"/v1/vehicles/{v['id']}")).json()["status"] == "in_shop"
    audit = (await client.get("/v1/audit", params={"category": "ai"})).json()["items"]
    auto = next(i for i in audit if i["action"].startswith("Carried out"))
    assert auto["actor_kind"] == "agent" and auto["actor_name"] == "Fleet agent"

    # Lowering the workspace maximum caps the agent's level again.
    await _overdue_vehicle(client, "V-4")
    await _policy(client, capability_max={"vehicle_in_shop": "approve_first"})
    detail = (await client.get("/v1/agents/fleet")).json()
    cap = next(c for c in detail["capabilities"] if c["kind"] == "vehicle_in_shop")
    assert cap["agent_level"] == "autonomous" and cap["level"] == "approve_first"
    await client.post("/v1/agents/run", params={"agent": "fleet"})
    second = next(s for s in await _suggestions(client, "fleet") if s["ref"] == "V-4")
    assert second["status"] == "open" and second["automatic"] is False


async def test_pause_all_and_disabled_agents_do_not_run(client: AsyncClient):
    await _overdue_vehicle(client)
    paused = await client.post("/v1/agents/pause", json={"paused": True})
    assert paused.status_code == 200 and paused.json()["paused"] is True
    assert paused.json()["paused_by"] == "Test Owner"
    refused = await client.post("/v1/agents/run")
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "agents_paused"
    # The worker's path: nothing happens either.
    t = await _tenant(client)
    async with open_tenant_session(tenant_db_name(t)) as session:
        result = await agents.run(session, t, "Company A")
        assert result.paused and result.created == 0
        count = await session.scalar(select(func.count()).select_from(AgentSuggestion))
        assert count == 0
    overview = (await client.get("/v1/agents/overview")).json()
    assert overview["paused"] and overview["agents_active"] == 0
    assert {a["status"] for a in overview["agents"]} == {"paused"}
    audit = (await client.get("/v1/audit", params={"category": "ai"})).json()["items"]
    assert any(i["action"] == "Paused all agents" for i in audit)

    await client.post("/v1/agents/pause", json={"paused": False})
    await client.put("/v1/agents/fleet", json={"enabled": False})
    run = (await client.post("/v1/agents/run", params={"agent": "fleet"})).json()
    assert run["created"] == 0
    assert await _suggestions(client, "fleet") == []
    await client.put("/v1/agents/fleet", json={"enabled": True})
    run = (await client.post("/v1/agents/run", params={"agent": "fleet"})).json()
    assert run["created"] == 1


async def test_dispatch_lookahead_guardrail(client: AsyncClient, customer_id: str):
    s = await _load(client, customer_id, hours=30)
    await _driver(client)
    await client.post("/v1/agents/run", params={"agent": "dispatch"})
    assert await _suggestions(client, "dispatch") == []  # outside the default 24 h
    resp = await client.put(
        "/v1/agents/dispatch",
        json={"guardrails": {"lookahead_hours": {"enabled": True, "value": "48"}}},
    )
    assert resp.status_code == 200, resp.text
    g = next(x for x in resp.json()["guardrails"] if x["key"] == "lookahead_hours")
    assert g["value"] == "48" and g["enabled"] is True
    overview = (await client.get("/v1/agents/overview")).json()
    dispatch = next(a for a in overview["agents"] if a["id"] == "dispatch")
    assert dispatch["stats"][0] == {"label": "Loads without a driver", "value": "1"}
    await client.post("/v1/agents/run", params={"agent": "dispatch"})
    assert (await _suggestions(client, "dispatch"))[0]["ref"] == s["number"]
    bad = await client.put(
        "/v1/agents/dispatch",
        json={"guardrails": {"lookahead_hours": {"enabled": True, "value": "999"}}},
    )
    assert bad.status_code == 400


async def test_customer_quiet_hours_hold_drafts_and_sending(client: AsyncClient):
    await _failed_delivery(client)
    t = await _tenant(client)
    async with open_tenant_session(tenant_db_name(t)) as session:
        await get_profile(session, t)  # quiet hours are in company time
        await session.commit()
        now = await agents.company_now(session, t)
    window = f"{(now - timedelta(hours=1)):%H:%M}-{(now + timedelta(hours=1)):%H:%M}"
    quiet = {"guardrails": {"quiet_hours": {"enabled": True, "value": window}}}
    assert (await client.put("/v1/agents/customer", json=quiet)).status_code == 200
    run = (await client.post("/v1/agents/run", params={"agent": "customer"})).json()
    assert run["created"] == 0 and "Quiet hours" in run["notes"][0]

    off = {"guardrails": {"quiet_hours": {"enabled": False, "value": window}}}
    await client.put("/v1/agents/customer", json=off)
    await client.post("/v1/agents/run", params={"agent": "customer"})
    sug = (await _suggestions(client, "customer"))[0]
    await client.put("/v1/agents/customer", json=quiet)
    held = await client.post(f"/v1/agents/suggestions/{sug['id']}/approve")
    assert held.status_code == 400 and "Quiet hours" in held.text
    assert (await _suggestions(client, "customer"))[0]["status"] == "open"
    assert not [m for m in get_dev_mailbox().messages if m.to == "laura@harbor.example"]


async def test_test_run_saves_and_sends_nothing(client: AsyncClient):
    await _overdue_vehicle(client)
    await _failed_delivery(client)
    t = await _tenant(client)
    async with open_tenant_session(tenant_db_name(t)) as session:
        events_before = await session.scalar(select(func.count()).select_from(OutboxEvent))
    out = await client.post("/v1/agents/fleet/test-run")
    assert out.status_code == 200, out.text
    items = out.json()["items"]
    assert len(items) == 1 and items[0]["kind"] == "vehicle_in_shop"
    assert items[0]["outcome"] == "ask" and items[0]["level"] == "approve_first"
    customer = (await client.post("/v1/agents/customer/test-run")).json()
    assert customer["items"][0]["kind"] == "email_customer"
    assert await _suggestions(client, "fleet") == []
    assert await _suggestions(client, "customer") == []
    assert get_dev_mailbox().messages == [] or all(
        m.to != "laura@harbor.example" for m in get_dev_mailbox().messages
    )
    async with open_tenant_session(tenant_db_name(t)) as session:
        assert await session.scalar(select(func.count()).select_from(OutboxEvent)) == (
            events_before
        )
    # A test run works for a disabled agent and while paused.
    await client.put("/v1/agents/fleet", json={"enabled": False})
    await client.post("/v1/agents/pause", json={"paused": True})
    assert len((await client.post("/v1/agents/fleet/test-run")).json()["items"]) == 1


async def test_dismiss_reason_required_by_policy(client: AsyncClient):
    await _overdue_vehicle(client)
    await _overdue_vehicle(client, "V-9")
    await client.post("/v1/agents/run", params={"agent": "fleet"})
    first, second = await _suggestions(client, "fleet")
    # Off by default: no reason needed.
    assert (await client.post(f"/v1/agents/suggestions/{first['id']}/dismiss")).status_code == 200
    await _policy(client, require_dismiss_reason=True)
    missing = await client.post(f"/v1/agents/suggestions/{second['id']}/dismiss", json={})
    assert missing.status_code == 400
    assert missing.json()["error"]["code"] == "dismiss_reason_required"
    ok = await client.post(
        f"/v1/agents/suggestions/{second['id']}/dismiss", json={"reason": "Booked last week"}
    )
    assert ok.status_code == 200 and ok.json()["dismiss_reason"] == "Booked last week"
    log = (await client.get("/v1/agents/activity", params={"decision": "dismissed"})).json()
    texts = {i["decision_text"] for i in log["items"]}
    assert "Dismissed by Test Owner · Booked last week" in texts


async def test_activity_filters_counts_and_csv(client: AsyncClient, customer_id: str):
    s = await _load(client, customer_id)
    await _driver(client)
    await _overdue_vehicle(client)
    await _overdue_vehicle(client, "V-5")
    await client.post("/v1/agents/run", params={"agent": "dispatch"})
    await client.post("/v1/agents/run", params={"agent": "fleet"})
    fleet = await _suggestions(client, "fleet")
    await client.post(f"/v1/agents/suggestions/{fleet[0]['id']}/approve")
    await client.post(f"/v1/agents/suggestions/{fleet[1]['id']}/dismiss")

    log = (await client.get("/v1/agents/activity", params={"days": 1})).json()
    assert log["counts"]["all"] == 3 and log["counts"]["approved"] == 1
    assert log["counts"]["dismissed"] == 1 and log["counts"]["waiting"] == 1
    waiting = (await client.get("/v1/agents/activity", params={"decision": "waiting"})).json()
    assert waiting["total"] == 1 and waiting["items"][0]["ref"] == s["number"]
    assert waiting["items"][0]["decision_text"] == "Waiting for approval"
    by_agent = (await client.get("/v1/agents/activity", params={"agent": "fleet"})).json()
    assert by_agent["total"] == 2
    found = (await client.get("/v1/agents/activity", params={"q": "v-5"})).json()
    assert found["total"] == 1 and found["items"][0]["ref"] == "V-5"
    page = (await client.get("/v1/agents/activity", params={"limit": 1, "offset": 1})).json()
    assert page["total"] == 3 and len(page["items"]) == 1

    resp = await client.get("/v1/agents/activity/export", params={"agent": "fleet"})
    assert resp.status_code == 200 and resp.headers["content-type"].startswith("text/csv")
    rows = list(csv.reader(io.StringIO(resp.text)))
    assert rows[0][:3] == ["time_utc", "agent", "action"] and len(rows) == 3
    assert {r[6] for r in rows[1:]} == {"approved", "dismissed"}

    detail = (await client.get("/v1/agents/fleet")).json()
    assert detail["today"]["suggestions"] == 2 and detail["today"]["approved"] == 1
    assert detail["today"]["dismissed"] == 1 and detail["today"]["pending"] == 0
    assert len(detail["days"]) == 30 and detail["days"][-1]["needed_approval"] == 2
    assert len(detail["recent"]) == 2 and detail["live_since"]
    overview = (await client.get("/v1/agents/overview")).json()
    assert overview["approved_30d"] == 1 and overview["dismissed_30d"] == 1
    assert overview["acceptance_rate_30d"] == 0.5 and overview["awaiting"] == 1

    bulk = await client.post(
        "/v1/agents/suggestions/approve-all", json={"ids": [waiting["items"][0]["id"]]}
    )
    assert bulk.json() == {"approved": 1, "failed": []}


async def test_approval_requests_go_to_the_chosen_approver(client: AsyncClient, monkeypatch):
    t = await _tenant(client)
    owner = (await client.get("/v1/auth/me")).json()["user"]
    owner_id = uuid.UUID(owner["id"])
    other_id = uuid.uuid4()
    members = [
        (owner_id, "Test Owner", owner["email"], "owner"),
        (other_id, "Dee Spatcher", "dee@a.example.com", "dispatcher"),
    ]

    async def fake_members(_control, _tenant_id):
        return members

    monkeypatch.setattr(notify, "_members", fake_members)
    saved = await _policy(client, approvers={"dispatch": {"user_id": owner["id"]}})
    assert next(a for a in saved["approvers"] if a["area"] == "dispatch")["user_id"] == owner["id"]
    not_member = await client.put(
        "/v1/ai/policy", json={"approvers": {"fleet": {"user_id": str(uuid.uuid4())}}}
    )
    assert not_member.status_code == 400

    def event(agent: str) -> OutboxEvent:
        return OutboxEvent(
            tenant_id=t,
            topic="agent_suggestion.created",
            key=str(uuid.uuid4()),
            payload={"agent": agent, "title": f"{agent} thing", "needs_approval": True},
            actor_kind="agent",
            actor_id=agent,
            actor_name="Agent",
            source="Rules",
        )

    mailbox = get_dev_mailbox()
    mailbox.messages.clear()
    async with open_tenant_session(tenant_db_name(t)) as session:
        await notify.deliver(session, None, t, [event("dispatch")])  # type: ignore[arg-type]
    assert [m.to for m in mailbox.messages] == [owner["email"]]
    mailbox.messages.clear()
    async with open_tenant_session(tenant_db_name(t)) as session:
        await notify.deliver(session, None, t, [event("fleet")])  # type: ignore[arg-type]
    assert sorted(m.to for m in mailbox.messages) == sorted([owner["email"], "dee@a.example.com"])

    # The approvals drawer says who it waits for.
    await _overdue_vehicle(client)
    await _policy(client, approvers={"fleet": {"user_id": owner["id"]}})
    await client.post("/v1/agents/run", params={"agent": "fleet"})
    sug = (await client.get("/v1/agents/suggestions", params={"actionable": True})).json()
    assert sug["items"][0]["waiting_for"] == "Test Owner"
    assert sug["items"][0]["decision_text"] == "Waiting for Test Owner"
