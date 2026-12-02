"""Developer platform: test and live keys, per-key rate limits and usage, the API reference."""

import uuid
from datetime import timedelta
from decimal import Decimal

import pytest
from httpx import AsyncClient
from sqlalchemy import select

from app.core.config import get_settings
from app.core.db import control_sessionmaker, utcnow
from app.core.ratelimit import api_quota
from app.modules.carrier_gateway.adapters.ups import UpsAdapter
from app.modules.carrier_gateway.base import RateQuote
from app.modules.identity.api_usage import prune_request_log
from app.modules.identity.models import ApiRequest
from tests.test_labels import UPS_ACCOUNT, addressed_shipment, buy, cheapest_test_quote


@pytest.fixture(autouse=True)
def _fresh_quota():
    api_quota.reset()
    yield
    api_quota.reset()


async def _key(client: AsyncClient, anon: AsyncClient, mode: str, access: str = "write") -> dict:
    made = await client.post(
        "/v1/api-keys", json={"name": f"{mode} key", "access": access, "mode": mode}
    )
    assert made.status_code == 201, made.text
    key = made.json()
    anon.headers["Authorization"] = f"Bearer {key['secret']}"
    return key


async def _production_ups(client: AsyncClient, monkeypatch) -> dict:
    async def ok(self):
        return None

    async def rate(self, request):
        q = RateQuote(
            carrier="ups",
            service="UPS Ground",
            service_code="03",
            amount=Decimal("14.95"),
            currency="USD",
            transit_days=1,
            quote_id="q",
        )
        return [q]

    monkeypatch.setattr(UpsAdapter, "verify", ok)
    monkeypatch.setattr(UpsAdapter, "rate", rate)
    body = {**UPS_ACCOUNT, "name": "UPS live", "environment": "production"}
    made = await client.post("/v1/carrier-accounts", json=body)
    assert made.status_code == 201, made.text
    return made.json()


async def test_keys_have_modes_and_prefixes(client: AsyncClient, anon: AsyncClient):
    test = await _key(client, anon, "test")
    live = await _key(client, anon, "live", access="read")
    assert test["secret"].startswith("lw_test_") and test["prefix"] == test["secret"][:16]
    assert live["secret"].startswith("lw_live_")
    listed = {k["name"]: k for k in (await client.get("/v1/api-keys")).json()}
    assert listed["test key"]["mode"] == "test" and listed["test key"]["rate_limit"] == 60
    assert listed["live key"]["mode"] == "live" and listed["live key"]["rate_limit"] == 120
    usage = listed["live key"]["usage"]
    assert usage["today"] == 0 and len(usage["days"]) == 14
    # Without a mode, a key is live (as keys made before modes existed).
    plain = (await client.post("/v1/api-keys", json={"name": "plain"})).json()
    assert plain["mode"] == "live" and plain["secret"].startswith("lw_live_")


async def test_test_key_only_rates_and_buys_on_sandbox_without_fees(
    client: AsyncClient, anon: AsyncClient, customer_id: str, monkeypatch
):
    monkeypatch.setenv("LABEL_FEE", "0.05")
    get_settings.cache_clear()
    ups = await _production_ups(client, monkeypatch)
    s = await addressed_shipment(client, customer_id)

    # The app (a person) sees the live UPS account; a test key doesn't.
    people = (await client.post(f"/v1/shipments/{s['id']}/rates")).json()
    assert any(q["carrier_account_id"] == ups["id"] for q in people["quotes"])
    await _key(client, anon, "test")
    rates = (await anon.post(f"/v1/shipments/{s['id']}/rates")).json()
    assert rates["quotes"] and all(q["test_carrier"] for q in rates["quotes"])
    assert rates["credit"] is None  # no fee for test keys

    live_quote = next(q for q in people["quotes"] if q["carrier_account_id"] == ups["id"])
    refused = await buy(anon, s["id"], live_quote)
    assert refused.status_code == 403 and refused.json()["error"]["code"] == "test_mode"

    # A test carrier label goes through with no credit at all: test keys pay no fee.
    bought = await buy(anon, s["id"], await cheapest_test_quote(anon, s["id"]))
    assert bought.status_code == 200, bought.text
    w = (await client.get("/v1/billing/wallet")).json()
    assert w["balance"] == "0.00" and w["entries"] == []
    get_settings.cache_clear()


async def test_rate_limit_headers_429_and_usage(
    client: AsyncClient, anon: AsyncClient, monkeypatch
):
    monkeypatch.setenv("API_TEST_RATE_LIMIT", "3")
    get_settings.cache_clear()
    await _key(client, anon, "test", access="read")

    first = await anon.get("/v1/shipments")
    assert first.status_code == 200
    assert first.headers["X-RateLimit-Limit"] == "3"
    assert first.headers["X-RateLimit-Remaining"] == "2"
    assert 0 < int(first.headers["X-RateLimit-Reset"]) <= 60
    assert (await anon.get("/v1/shipments/not-a-uuid")).status_code == 422  # counts as an error
    assert (await anon.get("/v1/shipments")).status_code == 200
    over = await anon.get("/v1/shipments")
    assert over.status_code == 429 and int(over.headers["Retry-After"]) >= 1
    assert over.headers["X-RateLimit-Remaining"] == "0"

    # People using the app aren't limited or counted.
    for _ in range(5):
        assert (await client.get("/v1/shipments")).status_code == 200
    usage = (await client.get("/v1/api-keys")).json()[0]["usage"]
    assert usage["today"] == 4 and usage["last_7_days"] == 4
    assert usage["errors_7_days"] == 2 and usage["limited_7_days"] == 1
    assert usage["days"][-1]["requests"] == 4
    get_settings.cache_clear()


def test_api_reference_lists_key_endpoints_with_their_access():
    from app.scripts.export_api_reference import build

    data = build()
    by = {(e["method"], e["path"]): e for e in data["endpoints"]}
    assert by[("GET", "/v1/shipments")]["access"] == "read"
    label = by[("POST", "/v1/shipments/{shipment_id}/label")]
    assert label["access"] == "write" and label["body"] == "BuyLabelIn"
    assert any(p["name"] == "Idempotency-Key" for p in label["params"])
    assert "BuyLabelIn" in data["models"]
    # Person-only and admin-only areas are left out.
    paths = {p for _, p in by}
    assert not any(p.startswith(("/v1/auth", "/v1/api-keys", "/v1/billing")) for p in paths)
    assert all("__" not in name for name in data["models"])
    assert {t["type"] for t in data["webhook_topics"]} >= {"shipment.created"}


async def test_request_log_records_calls_with_errors_and_ids(
    client: AsyncClient, other_client: AsyncClient, anon: AsyncClient
):
    await _key(client, anon, "test", access="read")
    anon.headers["User-Agent"] = "warehouse-sync/2.1"
    ok = await anon.get("/v1/shipments", params={"limit": 2})
    assert ok.status_code == 200 and len(ok.headers["Lanewise-Request-Id"]) == 32
    missing = await anon.get(f"/v1/shipments/{uuid.uuid4()}")
    assert missing.status_code == 404
    bad = await anon.get("/v1/shipments", params={"limit": "lots"})
    assert bad.status_code == 422
    # The error body still reaches the caller unchanged.
    assert missing.json()["error"]["code"] == "not_found"

    page = (await client.get("/v1/api-keys/requests")).json()
    assert page["retention_days"] == 30 and page["next_before"] is None
    newest, middle, oldest = page["items"]
    assert oldest["request_id"] == ok.headers["Lanewise-Request-Id"]
    assert oldest["status"] == 200 and oldest["query"] == "limit=2" and oldest["error"] == ""
    assert oldest["user_agent"] == "warehouse-sync/2.1" and oldest["duration_ms"] >= 0
    assert oldest["key_name"] == "test key" and oldest["key_mode"] == "test"
    assert middle["status"] == 404 and middle["error"].endswith("not found")
    assert newest["status"] == 422 and newest["error"].startswith("query.limit:")

    errors = (await client.get("/v1/api-keys/requests", params={"outcome": "errors"})).json()
    assert [r["status"] for r in errors["items"]] == [422, 404]
    found = await client.get("/v1/api-keys/requests", params={"request_id": middle["request_id"]})
    assert [r["id"] for r in found.json()["items"]] == [middle["id"]]

    first = (await client.get("/v1/api-keys/requests", params={"limit": 2})).json()
    assert len(first["items"]) == 2 and first["next_before"]
    rest = await client.get(
        "/v1/api-keys/requests", params={"limit": 2, "before": first["next_before"]}
    )
    assert [r["id"] for r in rest.json()["items"]] == [oldest["id"]]

    # Admins only, and only their own company's requests.
    assert (await anon.get("/v1/api-keys/requests")).status_code == 403
    assert (await other_client.get("/v1/api-keys/requests")).json()["items"] == []
    # People using the app aren't logged.
    await client.get("/v1/shipments")
    assert len((await client.get("/v1/api-keys/requests")).json()["items"]) == 4  # + the 403


async def test_request_log_is_pruned_after_30_days(client: AsyncClient, anon: AsyncClient):
    await _key(client, anon, "live", access="read")
    await anon.get("/v1/shipments")
    async with control_sessionmaker()() as session:
        row = await session.scalar(select(ApiRequest))
        row.created_at = utcnow() - timedelta(days=31)
        await session.commit()
    await anon.get("/v1/shipments")
    assert await prune_request_log() == 1
    assert len((await client.get("/v1/api-keys/requests")).json()["items"]) == 1
