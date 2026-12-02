"""Dated API versions: pinning, the header, response downgrades and deprecation headers.

There is one real version so far, so these tests add a made-up second version (renaming
`total` to `count` in the shipment list) and a made-up deprecation."""

import pytest
from httpx import AsyncClient

from app.core import versioning
from app.core.ratelimit import api_quota
from app.core.versioning import ApiVersion, Deprecation, VersionChange

FIRST = versioning.VERSIONS[0].date
NEXT = "2027-01-15"


@pytest.fixture(autouse=True)
def _fresh_quota():
    api_quota.reset()


def _rename_count_to_total(body: dict) -> dict:
    # The made-up breaking change: "count" was renamed "total". Old callers still get "count".
    body = dict(body)
    body["count"] = body.pop("total")
    return body


def add_next_version(monkeypatch) -> None:
    change = VersionChange(
        "`count` renamed `total`", ("GET /v1/shipments",), _rename_count_to_total
    )
    versions = [*versioning.VERSIONS, ApiVersion(NEXT, "Made-up test version", (change,))]
    monkeypatch.setattr(versioning, "VERSIONS", versions)


async def _key(client: AsyncClient, anon: AsyncClient) -> dict:
    key = (await client.post("/v1/api-keys", json={"name": "ERP", "mode": "test"})).json()
    anon.headers["Authorization"] = f"Bearer {key['secret']}"
    return key


async def test_every_response_names_its_version(client: AsyncClient, anon: AsyncClient):
    key = await _key(client, anon)
    assert key["api_version"] == FIRST == key["latest_version"]
    r = await anon.get("/v1/shipments")
    assert r.headers["Lanewise-Version"] == FIRST
    assert (await client.get("/v1/shipments")).headers["Lanewise-Version"] == FIRST
    log = (await client.get("/v1/api-keys/requests")).json()["items"]
    assert log[0]["api_version"] == FIRST and log[0]["deprecated"] is False


async def test_unknown_version_is_refused(client: AsyncClient, anon: AsyncClient):
    await _key(client, anon)
    r = await anon.get("/v1/shipments", headers={"Lanewise-Version": "2020-01-01"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "unknown_version"
    assert FIRST in r.json()["error"]["message"]
    bad = await anon.get("/v1/shipments", headers={"Lanewise-Version": "latest"})
    assert bad.status_code == 400


async def test_pinned_keys_keep_the_old_shape_until_moved(
    client: AsyncClient, anon: AsyncClient, monkeypatch
):
    key = await _key(client, anon)  # made before the new version: pinned to the first
    add_next_version(monkeypatch)

    old = await anon.get("/v1/shipments")
    assert old.headers["Lanewise-Version"] == FIRST
    assert "count" in old.json() and "total" not in old.json()
    # The header wins over the pin.
    new = await anon.get("/v1/shipments", headers={"Lanewise-Version": NEXT})
    assert new.headers["Lanewise-Version"] == NEXT and "total" in new.json()
    # People using the app always get the latest.
    person = await client.get("/v1/shipments")
    assert person.headers["Lanewise-Version"] == NEXT and "total" in person.json()

    listed = (await client.get("/v1/api-keys")).json()[0]
    assert listed["api_version"] == FIRST and listed["latest_version"] == NEXT
    # A key made now is pinned to the newest version.
    newer = (await client.post("/v1/api-keys", json={"name": "New"})).json()
    assert newer["api_version"] == NEXT
    moved = await client.patch(f"/v1/api-keys/{key['id']}", json={"api_version": NEXT})
    assert moved.status_code == 200 and moved.json()["api_version"] == NEXT
    after = await anon.get("/v1/shipments")
    assert after.headers["Lanewise-Version"] == NEXT and "total" in after.json()

    unknown = await client.patch(f"/v1/api-keys/{key['id']}", json={"api_version": "2030-01-01"})
    assert unknown.status_code == 400
    audit = (await client.get("/v1/audit")).json()["items"]
    assert any(i["action"] == "Changed an API key's API version" for i in audit)


async def test_deprecated_endpoints_say_so_and_are_counted(
    client: AsyncClient, anon: AsyncClient, monkeypatch
):
    monkeypatch.setattr(
        versioning,
        "DEPRECATIONS",
        {"GET /v1/shipments/lanes": Deprecation(since="2026-12-01", sunset="2027-06-01")},
    )
    await _key(client, anon)
    r = await anon.get("/v1/shipments/lanes")
    assert r.status_code == 200
    assert r.headers["Deprecation"] == "@1796083200"  # 2026-12-01T00:00:00Z
    assert r.headers["Sunset"] == "Tue, 01 Jun 2027 00:00:00 GMT"
    assert 'rel="deprecation"' in r.headers["Link"]
    assert "Deprecation" not in (await anon.get("/v1/shipments")).headers

    log = (await client.get("/v1/api-keys/requests")).json()["items"]
    assert [x["deprecated"] for x in log] == [False, True]
    assert (await client.get("/v1/api-keys")).json()[0]["deprecated_calls"] == 1
