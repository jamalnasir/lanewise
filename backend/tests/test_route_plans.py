"""Route plans: timing, optimization with delivery windows, apply, edit stops, manifest."""

from httpx import AsyncClient

from app.modules.routeplans import optimizer
from app.modules.routeplans.optimizer import StopSpec

DEPOT = {"name": "Oakland DC", "lat": 37.8044, "lng": -122.2711}
# Listed out of order: Vallejo (far) before Berkeley (near), and Martinez's window is early.
STOPS = [
    {
        "name": "Northgate · Vallejo",
        "lat": 38.1041,
        "lng": -122.2566,
        "window_start": "08:00",
        "window_end": "16:00",
    },
    {
        "name": "Vantage · Berkeley",
        "lat": 37.8715,
        "lng": -122.2727,
        "window_start": "07:00",
        "window_end": "16:00",
    },
    {
        "name": "Meridian · Martinez",
        "lat": 38.0194,
        "lng": -122.1341,
        "window_start": "07:00",
        "window_end": "08:15",
    },
    {
        "name": "Harborline · Emeryville",
        "lat": 37.8313,
        "lng": -122.2852,
        "window_start": "07:00",
        "window_end": "16:00",
    },
]


def test_optimizer_puts_stops_in_their_windows():
    # 3 stops; a 10-minute drive between any two places. Stop 2's window closes early.
    d = [[0 if i == j else 600 for j in range(4)] for i in range(4)]
    stops = [StopSpec(480, 960, 10), StopSpec(480, 960, 10), StopSpec(420, 440, 10)]
    cur = optimizer.evaluate([0, 1, 2], stops, d, d, depart=420)
    assert cur.in_window == 2  # stop 2 reached at 7:50, after 7:20
    best = optimizer.optimize([0, 1, 2], stops, d, d, depart=420)
    assert best.order[0] == 2 and best.in_window == 3
    assert best.visits[0].arrive == 430  # 7:00 + 10 min drive


async def create(client: AsyncClient) -> dict:
    resp = await client.post(
        "/v1/route-plans",
        json={
            "name": "East Bay loop",
            "plan_date": "2026-12-02",
            "depart_time": "07:00",
            "depot": DEPOT,
            "stops": STOPS,
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


async def test_plan_optimize_apply(client: AsyncClient):
    plan = await create(client)
    assert plan["code"] == "R-1001" and plan["road_times"] is False  # no OSRM in tests
    cur = plan["current_metrics"]
    assert cur["stops"] == 4 and cur["in_window"] < 4  # Martinez is late in this order
    assert [s["position"] for s in plan["current"]] == [1, 2, 3, 4]
    assert plan["current"][0]["eta"] > "07:00"

    opt = (await client.post(f"/v1/route-plans/{plan['id']}/optimize")).json()
    assert opt["has_proposal"] is True
    best = opt["proposed_metrics"]
    assert best["in_window"] == 4 and best["distance_mi"] < cur["distance_mi"]
    assert opt["proposed"][0]["name"] == "Meridian · Martinez" and opt["proposed"][0]["moved"] > 0
    assert "Meridian · Martinez arrives inside the delivery window" in opt["reason"]

    applied = (await client.post(f"/v1/route-plans/{plan['id']}/apply")).json()
    assert applied["has_proposal"] is False and applied["proposed"] is None
    assert [s["name"] for s in applied["current"]] == [s["name"] for s in opt["proposed"]]
    assert applied["current_metrics"]["in_window"] == 4

    listed = (
        await client.get("/v1/route-plans", params={"from": "2026-12-01", "to": "2026-12-07"})
    ).json()
    assert [p["code"] for p in listed] == ["R-1001"] and listed[0]["stops"] == 4


async def test_keep_current_edit_stops_and_manifest(client: AsyncClient):
    plan = await create(client)
    await client.post(f"/v1/route-plans/{plan['id']}/optimize")
    kept = (await client.post(f"/v1/route-plans/{plan['id']}/dismiss")).json()
    assert kept["has_proposal"] is False

    # Edit stops: drop Vallejo, move Emeryville first, add a new stop.
    current = {s["name"]: s for s in kept["current"]}
    keep = lambda s: {k: s[k] for k in ("id", "name", "lat", "lng", "window_start", "window_end")}  # noqa: E731
    body = {
        "stops": [
            keep(current["Harborline · Emeryville"]),
            keep(current["Vantage · Berkeley"]),
            {
                "name": "Summit · Benicia",
                "lat": 38.0494,
                "lng": -122.1586,
                "window_start": "10:30",
                "window_end": "12:30",
            },
        ]
    }
    edited = (await client.put(f"/v1/route-plans/{plan['id']}/stops", json=body)).json()
    assert [s["name"] for s in edited["current"]] == [
        "Harborline · Emeryville",
        "Vantage · Berkeley",
        "Summit · Benicia",
    ]
    assert edited["current"][0]["id"] == current["Harborline · Emeryville"]["id"]
    bad = {"stops": [body["stops"][0] | {"window_start": "12:00", "window_end": "09:00"}]}
    assert (await client.put(f"/v1/route-plans/{plan['id']}/stops", json=bad)).status_code == 400

    resp = await client.get(f"/v1/route-plans/{plan['id']}/manifest")
    assert resp.status_code == 200 and resp.headers["content-type"].startswith("text/csv")
    lines = resp.text.lstrip("﻿").split("\r\n")
    assert lines[0].startswith("R-1001 · East Bay loop") and "Harborline · Emeryville" in lines[5]
