"""Map routes through a fake OSRM server."""

import httpx
import pytest
from httpx import AsyncClient

from app.core.config import get_settings
from app.modules.routing import service

OAKLAND = [-122.2711, 37.8044]
SACRAMENTO = [-121.4944, 38.5816]
OCEAN = [-125.5, 36.0]


class FakeOsrm:
    def __init__(self) -> None:
        self.calls: list[str] = []

    def handler(self, req: httpx.Request) -> httpx.Response:
        self.calls.append(req.url.path)
        assert req.url.params["geometries"] == "geojson"
        coords = req.url.path.split("/route/v1/driving/")[1]
        if "-125.5" in coords:
            return httpx.Response(400, json={"code": "NoSegment", "message": "No road nearby"})
        a, b = (list(map(float, p.split(","))) for p in coords.split(";")[:2])
        mid = [(a[0] + b[0]) / 2 + 0.05, (a[1] + b[1]) / 2]
        return httpx.Response(
            200,
            json={
                "code": "Ok",
                "routes": [
                    {
                        "distance": 128_400.5,
                        "duration": 5_520.0,
                        "geometry": {"type": "LineString", "coordinates": [a, mid, b]},
                    }
                ],
            },
        )


@pytest.fixture
def osrm(monkeypatch) -> FakeOsrm:
    fake = FakeOsrm()
    monkeypatch.setenv("ROUTING_URL", "http://osrm:5000")
    monkeypatch.setenv("REDIS_URL", "")  # in-memory cache for these tests
    get_settings.cache_clear()
    service.clear_cache()
    monkeypatch.setattr(
        service, "HTTP", httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))
    )
    yield fake
    get_settings.cache_clear()


async def test_routes_follow_roads_and_are_cached(client: AsyncClient, osrm: FakeOsrm):
    body = {"paths": [[OAKLAND, SACRAMENTO]]}
    first = (await client.post("/v1/routes", json=body)).json()
    assert first["enabled"] is True
    route = first["routes"][0]
    assert len(route["coords"]) == 3 and route["coords"][0] == OAKLAND
    assert route["distance_m"] == 128_400.5 and route["duration_s"] == 5_520.0
    again = (await client.post("/v1/routes", json=body)).json()
    assert again == first and len(osrm.calls) == 1  # second answer came from the cache


async def test_no_road_gives_null_for_that_path(client: AsyncClient, osrm: FakeOsrm):
    resp = await client.post(
        "/v1/routes", json={"paths": [[OAKLAND, OCEAN], [SACRAMENTO, OAKLAND]]}
    )
    routes = resp.json()["routes"]
    assert routes[0] is None and routes[1] is not None


async def test_off_without_routing_url(client: AsyncClient, monkeypatch):
    monkeypatch.setenv("ROUTING_URL", "")
    get_settings.cache_clear()
    try:
        resp = await client.post("/v1/routes", json={"paths": [[OAKLAND, SACRAMENTO]]})
        assert resp.json() == {"routes": [None], "enabled": False}
    finally:
        get_settings.cache_clear()


async def test_validation(client: AsyncClient, anon: AsyncClient):
    assert (await client.post("/v1/routes", json={"paths": [[OAKLAND]]})).status_code == 422
    bad = {"paths": [[[37.8, -222.0], SACRAMENTO]]}
    assert (await client.post("/v1/routes", json=bad)).status_code == 422
    assert (
        await anon.post("/v1/routes", json={"paths": [[OAKLAND, SACRAMENTO]]})
    ).status_code == 401
