"""Webhooks: endpoints, fan-out from the outbox, signed delivery, retries and the log."""

import hashlib
import hmac
import json
import uuid

import httpx
from httpx import AsyncClient
from sqlalchemy import select

from app.core.db import open_tenant_session, tenant_db_name
from app.core.outbox import OutboxEvent
from app.modules.webhooks.models import WebhookDelivery
from app.modules.webhooks.service import DISABLE_AFTER, deliver_due, enqueue
from tests.conftest import shipment_payload


async def _tenant(client: AsyncClient) -> uuid.UUID:
    return uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])


def _recorder(status: int = 200):
    seen: list[httpx.Request] = []

    def handle(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        return httpx.Response(status)

    return seen, httpx.AsyncClient(transport=httpx.MockTransport(handle))


async def test_shipment_events_are_signed_and_delivered(client: AsyncClient, customer_id: str):
    made = await client.post(
        "/v1/webhooks",
        json={"url": "http://localhost:9999/hooks", "events": ["shipment.created"]},
    )
    assert made.status_code == 201, made.text
    ep = made.json()
    assert ep["secret"].startswith("whsec_") and ep["secret_hint"] == ep["secret"][-4:]
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()

    t = await _tenant(client)
    async with open_tenant_session(tenant_db_name(t)) as session:
        events = list(await session.scalars(select(OutboxEvent)))
        assert await enqueue(session, events) == 1  # only shipment.created is subscribed
        seen, http = _recorder(200)
        assert await deliver_due(session, client=http) == 1
        d = await session.scalar(select(WebhookDelivery))
        assert d.status == "succeeded" and d.attempts == 1 and d.last_status_code == 200

    req = seen[0]
    body = json.loads(req.content)
    assert body["type"] == "shipment.created" and body["data"]["shipment"]["number"] == s["number"]
    sig = dict(p.split("=", 1) for p in req.headers["Lanewise-Signature"].split(","))
    expected = hmac.new(
        ep["secret"].encode(), f"{sig['t']}.".encode() + req.content, hashlib.sha256
    ).hexdigest()
    assert hmac.compare_digest(sig["v1"], expected)
    assert req.headers["Lanewise-Event"] == "shipment.created"

    log = (await client.get(f"/v1/webhooks/{ep['id']}/deliveries")).json()
    assert log[0]["status"] == "succeeded" and log[0]["topic"] == "shipment.created"
    listed = (await client.get("/v1/webhooks")).json()
    assert listed[0]["delivered_24h"] == 1 and "secret" not in listed[0]


async def test_failures_retry_then_switch_the_endpoint_off(client: AsyncClient):
    ep = (await client.post("/v1/webhooks", json={"url": "http://localhost:9999/down"})).json()
    test = await client.post(f"/v1/webhooks/{ep['id']}/test")
    assert test.status_code == 202 and test.json()["topic"] == "webhook.test"
    t = await _tenant(client)
    async with open_tenant_session(tenant_db_name(t)) as session:
        _, http = _recorder(500)
        await deliver_due(session, client=http)
        d = await session.scalar(select(WebhookDelivery))
        assert d.status == "pending" and d.attempts == 1 and d.last_error == "HTTP 500"
        assert d.next_attempt_at is not None
    retry = await client.post(f"/v1/webhooks/deliveries/{test.json()['id']}/retry")
    assert retry.json()["status"] == "pending"

    # Enough failures in a row switch the endpoint off.
    async with open_tenant_session(tenant_db_name(t)) as session:
        for _ in range(DISABLE_AFTER):
            d = await session.scalar(select(WebhookDelivery))
            d.status, d.next_attempt_at, d.attempts = "pending", d.created_at, 0
            await session.commit()
            await deliver_due(session, client=_recorder(503)[1])
    after = (await client.get("/v1/webhooks")).json()[0]
    assert after["active"] is False and "Switched off" in after["disabled_reason"]
    # Switching it back on clears the counter.
    on = await client.patch(f"/v1/webhooks/{ep['id']}", json={"active": True})
    assert on.json()["active"] is True and on.json()["disabled_reason"] == ""


async def test_validation_and_secret_rotation(client: AsyncClient):
    bad = await client.post("/v1/webhooks", json={"url": "ftp://x.example", "events": ["*"]})
    assert bad.status_code == 400
    unknown = await client.post(
        "/v1/webhooks", json={"url": "http://localhost:1/x", "events": ["nope.happened"]}
    )
    assert unknown.status_code == 422
    ep = (await client.post("/v1/webhooks", json={"url": "http://localhost:1/x"})).json()
    rotated = (await client.post(f"/v1/webhooks/{ep['id']}/rotate-secret")).json()
    assert rotated["secret"] != ep["secret"]
    topics = (await client.get("/v1/webhooks/topics")).json()
    assert {
        "topic": "shipment.status_changed",
        "description": "A shipment moved to a new status",
    } in topics
    assert (await client.delete(f"/v1/webhooks/{ep['id']}")).status_code == 204
    assert (await client.get("/v1/webhooks")).json() == []
