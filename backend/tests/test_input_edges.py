"""Inputs the API fuzzer (tests/test_fuzz.py) found crashing the API, kept as plain tests."""

import pytest
from httpx import AsyncClient

BAD_ZONES = [":", " ", '"', "../etc", "Not/AZone"]


@pytest.mark.parametrize("tz", BAD_ZONES)
async def test_malformed_time_zones_fall_back_instead_of_crashing(client: AsyncClient, tz: str):
    # On Windows, zoneinfo raises OSError/PermissionError (not ZoneInfoNotFoundError) for some.
    assert (await client.get("/v1/exceptions", params={"tz": tz})).status_code == 200
    assert (await client.get("/v1/search", params={"q": "a", "tz": tz})).status_code == 200
    assert (await client.get("/v1/shipments", params={"day": "today", "tz": tz})).status_code == 200


@pytest.mark.parametrize("tz", BAD_ZONES)
async def test_scheduling_a_report_rejects_a_malformed_zone(client: AsyncClient, tz: str):
    me = (await client.get("/v1/reports/options")).json()["me"]
    ok = await client.post(
        "/v1/reports/scheduled", json={"recipients": [me], "time_zone": "America/Chicago"}
    )
    assert ok.status_code == 201, ok.text  # the same body is accepted with a real zone
    bad = await client.post("/v1/reports/scheduled", json={"recipients": [me], "time_zone": tz})
    assert bad.status_code == 400 and "time zone" in bad.text.lower(), bad.text


LISTS = ["/v1/orders", "/v1/returns", "/v1/inbox/conversations", "/v1/shipments", "/v1/customers"]


@pytest.mark.parametrize("path", LISTS)
async def test_huge_offsets_are_refused_not_sent_to_the_database(client: AsyncClient, path: str):
    r = await client.get(path, params={"offset": 10**20})
    assert r.status_code == 422


ABSURD = [
    {"weight_lb": 1e300},
    {"weight_lb": 10, "length_in": 1e308},
    {"weight_lb": 10, "pallets": 10**9},
]


@pytest.mark.parametrize("parcel", ABSURD)
async def test_rate_shop_refuses_absurd_parcels(client: AsyncClient, parcel: dict):
    address = {"line1": "1 Main St", "city": "Oakland", "region": "CA", "postal_code": "94607"}
    r = await client.post(
        "/v1/rates", json={"origin": address, "destination": address, "parcels": [parcel]}
    )
    assert r.status_code == 422


async def test_downloads_are_documented_with_their_real_content_type(client: AsyncClient):
    spec = (await client.get("/openapi.json")).json()
    content = spec["paths"]["/v1/customers/export.csv"]["get"]["responses"]["200"]["content"]
    assert list(content) == ["text/csv"]
    r = await client.get("/v1/customers/export.csv")
    assert r.headers["content-type"].startswith("text/csv")
