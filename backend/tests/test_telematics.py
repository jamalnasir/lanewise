"""Telematics: Samsara and Motive connections, matching readings to the fleet, live readings."""

import json

import httpx
import pytest
from httpx import AsyncClient

from app.modules.telematics import service

VIN = "1FUJGLDR5CLBP8834"


def _ago(minutes: int) -> str:
    """A reading time relative to now (the live view drops readings over a week old)."""
    from datetime import timedelta

    from app.core.db import utcnow

    return (utcnow() - timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%SZ")


def _samsara(token_ok: bool = True):
    seen: list[httpx.Request] = []

    def handle(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        if not token_ok:
            return httpx.Response(401, json={"message": "Unauthorized", "requestId": "x"})
        page = {"endCursor": "", "hasNextPage": False}
        if req.url.path == "/fleet/vehicles":
            data = [
                {"id": "281474", "name": "Truck 12", "vin": VIN, "licensePlate": "7ABC123"},
                {"id": "999", "name": "Unknown truck", "vin": "", "licensePlate": ""},
            ]
            return httpx.Response(200, json={"data": data, "pagination": page})
        if req.url.path == "/fleet/vehicles/stats":
            gps = {
                "time": _ago(65),
                "latitude": 37.7749,
                "longitude": -122.4194,
                "headingDegrees": 90,
                "speedMilesPerHour": 54.5,
                "reverseGeo": {"formattedLocation": "San Francisco, CA"},
            }
            data = [
                {"id": "281474", "name": "Truck 12", "gps": gps, "fuelPercent": {"value": 63}},
                {"id": "999", "name": "Unknown truck", "gps": gps},
            ]
            return httpx.Response(200, json={"data": data, "pagination": page})
        if req.url.path == "/fleet/hos/clocks":
            clocks = {
                "drive": {"driveRemainingDurationMs": 18_000_000},
                "shift": {"shiftRemainingDurationMs": 25_200_000},
                "cycle": {"cycleRemainingDurationMs": 144_000_000},
            }
            data = [
                {
                    "driver": {"id": "88668", "name": "Ana  Local"},
                    "currentDutyStatus": {"hosStatusType": "driving"},
                    "clocks": clocks,
                }
            ]
            return httpx.Response(200, json={"data": data, "pagination": page})
        return httpx.Response(404)

    return seen, httpx.AsyncClient(transport=httpx.MockTransport(handle))


def _motive():
    def handle(req: httpx.Request) -> httpx.Response:
        assert req.headers["X-API-Key"] == "motive-key-1234"
        page = {"per_page": 100, "page_no": 1, "total": 1}
        if req.url.path == "/v1/vehicle_locations":
            loc = {
                "lat": 47.565647,
                "lon": -122.276261,
                "description": "Seattle, WA",
                "located_at": _ago(60),
                "bearing": 180,
                "speed": 0,
            }
            v = {"id": 42, "number": "V-7", "vin": None, "current_location": loc}
            return httpx.Response(200, json={"vehicles": [{"vehicle": v}], "pagination": page})
        if req.url.path == "/v1/available_time":
            u = {
                "id": 7,
                "first_name": "Ana",
                "last_name": "Local",
                "email": "",
                "duty_status": "off_duty",
                "available_time": {"cycle": 214800, "shift": 49200, "drive": 39600},
            }
            return httpx.Response(200, json={"users": [{"user": u}], "pagination": page})
        return httpx.Response(404)

    return httpx.AsyncClient(transport=httpx.MockTransport(handle))


@pytest.fixture
async def fleet(client: AsyncClient) -> dict:
    v = (await client.post("/v1/vehicles", json={"code": "V-7", "vin": VIN})).json()
    d = (await client.post("/v1/drivers", json={"name": "Ana Local"})).json()
    return {"vehicle": v["id"], "driver": d["id"]}


async def test_samsara_connects_and_matches_the_fleet(client: AsyncClient, fleet: dict):
    seen, service.HTTP = _samsara()
    try:
        r = await client.put(
            "/v1/telematics/connections/samsara", json={"token": "samsara_api_token_123"}
        )
    finally:
        service.HTTP = None
    assert r.status_code == 200, r.text
    c = r.json()
    assert c["connected"] and c["vehicles_seen"] == 2 and c["vehicles_matched"] == 1
    assert c["drivers_matched"] == 1 and c["last_error"] == ""
    assert seen[0].headers["Authorization"] == "Bearer samsara_api_token_123"
    assert "gps" in seen[1].url.params["types"]

    live = (await client.get("/v1/telematics/live")).json()
    assert live["connected"] is True
    [v] = live["vehicles"]
    assert v["vehicle_id"] == fleet["vehicle"] and v["speed_mph"] == 54.5
    assert v["location"] == "San Francisco, CA" and v["fuel_pct"] == 63
    [d] = live["drivers"]
    assert d["driver_id"] == fleet["driver"] and d["duty_status"] == "driving"
    assert (d["drive_left_s"], d["shift_left_s"], d["cycle_left_s"]) == (18000, 25200, 144000)

    listed = (await client.get("/v1/telematics/connections")).json()
    assert [x["provider"] for x in listed] == ["samsara", "motive"]
    assert "token" not in json.dumps(listed)

    assert (await client.delete("/v1/telematics/connections/samsara")).status_code == 204
    after = (await client.get("/v1/telematics/live")).json()
    assert after == {"connected": False, "vehicles": [], "drivers": []}


async def test_motive_matches_by_vehicle_number_and_name(client: AsyncClient, fleet: dict):
    service.HTTP = _motive()
    try:
        r = await client.put("/v1/telematics/connections/motive", json={"token": "motive-key-1234"})
    finally:
        service.HTTP = None
    assert r.status_code == 200, r.text
    live = (await client.get("/v1/telematics/live")).json()
    [v] = live["vehicles"]
    assert v["vehicle_id"] == fleet["vehicle"] and v["location"] == "Seattle, WA"
    assert v["speed_mph"] == 0 and v["heading"] == 180
    [d] = live["drivers"]
    assert d["duty_status"] == "off_duty" and d["drive_left_s"] == 39600
    driver = (await client.get(f"/v1/drivers/{fleet['driver']}")).json()
    assert driver["duty_status"] == "off_duty"  # the ELD's status is the driver's status


async def test_a_refused_token_is_not_kept(client: AsyncClient):
    _, service.HTTP = _samsara(token_ok=False)
    try:
        r = await client.put(
            "/v1/telematics/connections/samsara", json={"token": "wrong_token_123"}
        )
    finally:
        service.HTTP = None
    assert r.status_code == 400 and "refused" in r.json()["error"]["message"].lower()
    listed = (await client.get("/v1/telematics/connections")).json()
    assert all(not x["connected"] for x in listed)
