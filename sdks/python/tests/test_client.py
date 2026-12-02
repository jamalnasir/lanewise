"""The Python client against a fake API (httpx.MockTransport): auth, arguments, retries,
idempotency, errors, downloads and webhook signatures."""

import hashlib
import hmac
import json
import time

import httpx
import pytest

import lanewise
from lanewise import (
    InternalServerError,
    Lanewise,
    NotFoundError,
    RateLimitError,
    ValidationError,
    webhooks,
)


class FakeAPI:
    def __init__(self, *responses: httpx.Response) -> None:
        self.responses = list(responses)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.responses.pop(0)


def client(fake: FakeAPI, **kw) -> tuple[Lanewise, list[float]]:
    c = Lanewise(
        "lw_test_abc",
        base_url="https://api.example.test/",
        http_client=httpx.Client(transport=httpx.MockTransport(fake)),
        **kw,
    )
    slept: list[float] = []
    c._sleep = slept.append
    return c, slept


def ok(data, status=200, **headers) -> httpx.Response:
    return httpx.Response(status, json=data, headers={"Lanewise-Request-Id": "req1", **headers})


def test_list_sends_key_and_only_given_query():
    fake = FakeAPI(ok({"items": [{"number": "SL-1"}], "total": 1}))
    c, _ = client(fake)
    page = c.shipments.list_shipments(limit=5, unassigned=True, customer_id=None)
    assert page["items"][0]["number"] == "SL-1"
    req = fake.requests[0]
    assert req.url.path == "/v1/shipments"
    assert dict(req.url.params) == {"limit": "5", "unassigned": "true"}
    assert req.headers["Authorization"] == "Bearer lw_test_abc"
    assert req.headers["User-Agent"].startswith("lanewise-python/")
    assert req.headers["Lanewise-Version"] == lanewise.API_VERSION
    assert c.test_mode is True


def test_reserved_names_and_path_encoding():
    fake = FakeAPI(ok([]), ok({}))
    c, _ = client(fake)
    c.routes.list_plans(from_="2026-12-03")
    assert dict(fake.requests[0].url.params) == {"from": "2026-12-03"}
    c.shipments.get_shipment("a/b c")
    assert fake.requests[1].url.raw_path == b"/v1/shipments/a%2Fb%20c"


def test_label_purchase_keeps_one_idempotency_key_across_retries():
    fake = FakeAPI(httpx.Response(503), ok({"tracking_number": "1Z"}))
    c, slept = client(fake)
    out = c.shipments.buy_label("s1", carrier="ups", service_code="03")
    assert out["tracking_number"] == "1Z" and len(slept) == 1
    first, second = fake.requests
    assert json.loads(first.content) == {"carrier": "ups", "service_code": "03"}  # no NOT_GIVEN
    key = first.headers["Idempotency-Key"]
    assert key and second.headers["Idempotency-Key"] == key


def test_own_idempotency_key_is_used():
    fake = FakeAPI(ok({}))
    c, _ = client(fake)
    c.shipments.buy_label("s1", carrier="ups", service_code="03", idempotency_key="order-77")
    assert fake.requests[0].headers["Idempotency-Key"] == "order-77"


def test_429_waits_for_retry_after_then_gives_up_with_request_id():
    limited = httpx.Response(
        429,
        json={"detail": "Rate limit reached"},
        headers={"Retry-After": "7", "Lanewise-Request-Id": "req9"},
    )
    fake = FakeAPI(limited, limited, limited)
    c, slept = client(fake)
    with pytest.raises(RateLimitError) as err:
        c.shipments.list_shipments()
    assert slept == [7.0, 7.0] and len(fake.requests) == 3
    assert err.value.status == 429 and err.value.request_id == "req9"


def test_posts_without_idempotency_are_not_retried_on_5xx():
    fake = FakeAPI(httpx.Response(503, json={"error": {"code": "x", "message": "down"}}))
    c, slept = client(fake)
    with pytest.raises(InternalServerError):
        c.shipments.refresh_tracking("s1")
    assert slept == [] and len(fake.requests) == 1


def test_errors_carry_code_message_and_validation_details():
    fake = FakeAPI(
        httpx.Response(
            404,
            json={"error": {"code": "not_found", "message": "shipment s1 not found"}},
            headers={"Lanewise-Request-Id": "abc"},
        ),
        httpx.Response(
            422,
            json={
                "detail": [{"loc": ["query", "limit"], "msg": "Input should be a valid integer"}]
            },
        ),
    )
    c, _ = client(fake)
    with pytest.raises(NotFoundError) as nf:
        c.shipments.get_shipment("s1")
    assert (nf.value.code, nf.value.message, nf.value.request_id) == (
        "not_found",
        "shipment s1 not found",
        "abc",
    )
    with pytest.raises(ValidationError) as ve:
        c.shipments.list_shipments()
    assert ve.value.message == "query.limit: Input should be a valid integer"


def test_downloads_return_bytes_and_204_returns_none():
    fake = FakeAPI(httpx.Response(200, content=b"%PDF-1.7"), httpx.Response(204))
    c, _ = client(fake)
    assert c.shipments.download_label("s1") == b"%PDF-1.7"
    assert c.inbox.delete_template("t1") is None
    assert fake.requests[1].method == "DELETE"


def test_needs_a_key(monkeypatch):
    monkeypatch.delenv("LANEWISE_KEY", raising=False)
    with pytest.raises(ValueError, match="LANEWISE_KEY"):
        Lanewise()
    monkeypatch.setenv("LANEWISE_KEY", "lw_live_x")
    http = httpx.Client(transport=httpx.MockTransport(FakeAPI()))
    assert Lanewise(http_client=http).test_mode is False


def test_webhook_signatures():
    secret, body = "whsec_1", b'{"id":"evt_1","type":"webhook.test"}'
    t = int(time.time())
    sig = hmac.new(secret.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest()
    header = f"t={t},v1={sig}"
    assert webhooks.construct_event(body, header, secret)["type"] == "webhook.test"
    assert not webhooks.verify("wrong", header, body)
    assert not webhooks.verify(secret, f"t={t - 1000},v1={sig}", body)
    with pytest.raises(webhooks.SignatureVerificationError):
        webhooks.construct_event(body, "garbage", secret)
