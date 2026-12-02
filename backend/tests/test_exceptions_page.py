"""The exceptions list joins each exception to the agents' newest suggestion about it, and adds
the day's agent summary and what got resolved today."""

from httpx import AsyncClient

from tests.test_route_exception_agents import _company, _failed_delivery, _suggestions


async def test_failed_delivery_shows_the_rebook_and_needs_approval(client: AsyncClient):
    await _company(client)
    s = await _failed_delivery(client)
    await client.post("/v1/agents/run", params={"agent": "exception"})
    sug = next(x for x in await _suggestions(client, "exception") if x["kind"] == "rebook_delivery")

    data = (await client.get("/v1/exceptions", params={"tz": "UTC"})).json()
    row = next(e for e in data["items"] if e["id"].startswith("failed:"))
    assert row["ref"] == s["number"]
    assert row["window_start"] and row["window_end"]
    rec = row["recommendation"]
    assert rec["id"] == sug["id"] and rec["agent"] == "exception"
    assert rec["decision"] == "waiting" and rec["actionable"] is True
    assert row["status"] == "needs_approval"
    summary = data["summary"]
    assert summary["awaiting_approval"] >= 1 and summary["oldest_awaiting_at"]
    assert data["monitoring"] >= 1
    assert data["resolved"] == []

    # Approved: the shipment is rebooked (no longer failed) and shows under resolved today.
    assert (await client.post(f"/v1/agents/suggestions/{sug['id']}/approve")).status_code == 200
    data = (await client.get("/v1/exceptions")).json()
    assert not any(e["id"] == f"failed:{s['id']}" for e in data["items"])
    done = next(r for r in data["resolved"] if r["id"] == sug["id"])
    assert done["ref"] == s["number"] and done["automatic"] is False and done["resolved_by"]
    assert data["summary"]["resolved_today"] >= 1
    assert data["summary"]["avg_resolve_minutes"] is not None


async def test_bad_time_zone_falls_back_to_utc(client: AsyncClient):
    resp = await client.get("/v1/exceptions", params={"tz": "Not/AZone"})
    assert resp.status_code == 200
    assert resp.json()["summary"]["auto_resolved_today"] == 0
