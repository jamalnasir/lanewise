"""The dispatch timeline is built from real shipments, per driver and per day."""

from datetime import timedelta

from httpx import AsyncClient

from app.core.db import utcnow
from tests.conftest import shipment_payload


async def _driver(client: AsyncClient, name: str) -> dict:
    resp = await client.post("/v1/drivers", json={"name": name, "skip_onboarding": True})
    assert resp.status_code == 201, resp.text
    return resp.json()


async def test_timeline_rows_blocks_and_unassigned(client: AsyncClient, customer_id: str):
    ana = await _driver(client, "Ana Ruiz")
    await _driver(client, "Ben Cho")
    now = utcnow()
    body = shipment_payload(customer_id)
    body["pickup"]["window_start"] = (now - timedelta(hours=1)).isoformat()
    body["pickup"]["window_end"] = (now + timedelta(hours=1)).isoformat()
    body["delivery"]["window_start"] = (now + timedelta(hours=3)).isoformat()
    body["delivery"]["window_end"] = (now + timedelta(hours=4)).isoformat()
    mine = (await client.post("/v1/shipments", json=body)).json()
    loose = (await client.post("/v1/shipments", json=body)).json()
    assign = await client.put(
        f"/v1/shipments/{mine['id']}/assignment", json={"driver_id": ana["id"]}
    )
    assert assign.status_code == 200, assign.text

    tl = (await client.get("/v1/dispatch/timeline", params={"tz": "UTC"})).json()
    assert tl["time_zone"] == "UTC" and tl["now_hour"] is not None
    assert tl["start_hour"] <= 6 and tl["end_hour"] >= 18
    # Drivers with loads come first.
    assert tl["rows"][0]["name"] == "Ana Ruiz"
    block = tl["rows"][0]["blocks"][0]
    assert block["number"] == mine["number"] and block["tone"] in ("planned", "late")
    assert block["start"] < block["end"]
    assert tl["rows"][1]["name"] == "Ben Cho" and tl["rows"][1]["blocks"] == []
    assert [b["number"] for b in tl["unassigned"]] == [loose["number"]]


async def test_timeline_other_day_and_bad_zone(client: AsyncClient):
    yesterday = (utcnow() - timedelta(days=30)).date().isoformat()
    tl = (await client.get("/v1/dispatch/timeline", params={"day": yesterday})).json()
    assert tl["now_hour"] is None and tl["rows"] == [] and tl["unassigned"] == []
    # An unknown zone falls back to the company's.
    odd = (await client.get("/v1/dispatch/timeline", params={"tz": "Mars/Base"})).json()
    assert odd["time_zone"] != "Mars/Base"
