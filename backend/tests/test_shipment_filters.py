"""Shipment list filters (driver, unassigned, risk, lane, day) and sorting."""

from datetime import timedelta

from httpx import AsyncClient

from app.core.db import utcnow
from tests.conftest import shipment_payload


def _body(customer_id: str, origin: str, destination: str, days_ahead: int = 0) -> dict:
    now = utcnow() + timedelta(days=days_ahead)
    body = shipment_payload(customer_id)
    body["pickup"].update(
        {
            "city": origin,
            "window_start": (now - timedelta(hours=2)).isoformat(),
            "window_end": (now - timedelta(hours=1)).isoformat(),
        }
    )
    body["delivery"].update(
        {
            "city": destination,
            "window_start": (now + timedelta(hours=1)).isoformat(),
            "window_end": (now + timedelta(hours=2)).isoformat(),
        }
    )
    return body


async def test_filters_and_sort(client: AsyncClient, customer_id: str):
    a = (
        await client.post("/v1/shipments", json=_body(customer_id, "Oakland", "Sacramento"))
    ).json()
    b = (
        await client.post("/v1/shipments", json=_body(customer_id, "Oakland", "Sacramento"))
    ).json()
    c = (
        await client.post(
            "/v1/shipments", json=_body(customer_id, "Tracy", "Fremont", days_ahead=3)
        )
    ).json()
    driver = (
        await client.post("/v1/drivers", json={"name": "Ana Ruiz", "skip_onboarding": True})
    ).json()
    await client.put(f"/v1/shipments/{a['id']}/assignment", json={"driver_id": driver["id"]})

    def numbers(resp):
        return {s["number"] for s in resp.json()["items"]}

    mine = await client.get("/v1/shipments", params={"driver_id": driver["id"]})
    assert numbers(mine) == {a["number"]}
    loose = await client.get("/v1/shipments", params={"unassigned": True})
    assert numbers(loose) == {b["number"], c["number"]}

    lane = await client.get("/v1/shipments", params={"lane": "Oakland|Sacramento"})
    assert numbers(lane) == {a["number"], b["number"]}
    lanes = (await client.get("/v1/shipments/lanes")).json()
    assert lanes[0] == {"origin": "Oakland", "destination": "Sacramento", "shipments": 2}

    today = await client.get("/v1/shipments", params={"day": "today", "tz": "UTC"})
    assert c["number"] not in numbers(today) and a["number"] in numbers(today)
    week = await client.get("/v1/shipments", params={"day": "week", "tz": "UTC"})
    assert numbers(week) >= {a["number"], c["number"]}

    risk = await client.get("/v1/shipments", params={"risk": "low"})
    assert risk.status_code == 200
    assert all(s["risk_level"] == "low" for s in risk.json()["items"])

    asc = (await client.get("/v1/shipments", params={"sort": "number"})).json()["items"]
    desc = (await client.get("/v1/shipments", params={"sort": "number", "order": "desc"})).json()[
        "items"
    ]
    assert [s["number"] for s in asc] == sorted(s["number"] for s in asc)
    assert [s["number"] for s in desc] == [s["number"] for s in asc][::-1]
    assert (await client.get("/v1/shipments", params={"sort": "nope"})).status_code == 422
