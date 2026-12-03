"""Fan-out and delivery of webhooks.

The outbox relay calls `enqueue` for each batch of new events: every active endpoint that
subscribes to the topic gets a delivery row. The worker then calls `deliver_due`: each due
delivery is POSTed as JSON with a signature header, and failed ones are retried with backoff.

Signature (like Stripe's): `Lanewise-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of
"<t>.<raw body>" with the endpoint's secret>`. Receivers recompute it and reject old `t`.
"""

import hashlib
import hmac
import ipaddress
import json
import logging
import socket
import time
from datetime import timedelta
from urllib.parse import urlparse

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.crypto import unseal
from app.core.db import utcnow
from app.core.outbox import OutboxEvent
from app.modules.webhooks.models import WebhookDelivery, WebhookEndpoint

log = logging.getLogger("webhooks")
SECRET_PURPOSE = "webhook-secret"
# Topics a webhook can subscribe to (the events another system can act on).
TOPICS = {
    "shipment.created": "A shipment was created",
    "shipment.status_changed": "A shipment moved to a new status",
    "shipment.assigned": "A driver or vehicle was assigned",
    "shipment.rebooked": "A failed delivery was rebooked",
    "shipment.temperature_excursion": "A sensor read outside the shipment's temperature range",
    "shipment.temperature_range_changed": "A shipment's temperature range changed (readings "
    "so far re-checked)",
    "device.offline": "A sensor on a moving shipment stopped reporting",
    "device.online": "A sensor that was offline is reporting again",
    "device.low_battery": "A sensor's battery is low",
    "document.uploaded": "A document was uploaded",
    "document.requested": "A document was requested from a driver",
    "exception.logged": "Someone logged an exception",
    "exception.resolved": "A logged exception was resolved",
    "return.received": "A return was received",
    "return.rejected": "A return was rejected",
    "customer.created": "A customer was added",
    "route_plan.created": "A route plan was created",
    "route_plan.optimized": "A route plan was re-ordered",
    "pick_list.packed": "An order was picked and packed in the warehouse",
    "cycle_count.completed": "A cycle count was completed (with its differences)",
    "webhook.test": "A test event (sent from Settings)",
}
RETRY_AFTER = [60, 300, 1800, 7200, 21600, 43200]  # seconds between attempts
MAX_ATTEMPTS = len(RETRY_AFTER) + 1
DISABLE_AFTER = 20  # consecutive failed deliveries switch the endpoint off
TIMEOUT = 10.0


def subscribed(ep: WebhookEndpoint, topic: str) -> bool:
    return "*" in (ep.events or []) or topic in (ep.events or [])


def sign(secret: str, body: bytes, at: int) -> str:
    mac = hmac.new(secret.encode(), f"{at}.".encode() + body, hashlib.sha256).hexdigest()
    return f"t={at},v1={mac}"


def unsafe_url_reason(url: str) -> str:
    """Why we won't call this URL ('' if fine): https only, and never our own network."""
    u = urlparse(url)
    local = get_settings().app_env in ("local", "test")
    if u.scheme not in ("https", "http") or not u.hostname:
        return "Use a full https:// URL"
    if u.scheme == "http" and not local:
        return "Webhook URLs must use https"
    if local:
        return ""
    try:
        infos = socket.getaddrinfo(u.hostname, u.port or 443, proto=socket.IPPROTO_TCP)
    except OSError:
        return "The host name doesn't resolve"
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
            return "Webhook URLs can't point to a private network"
    return ""


async def _shipment_summary(session: AsyncSession, key: str) -> dict:
    from app.modules.shipments.models import Shipment

    try:
        import uuid

        s = await session.get(Shipment, uuid.UUID(key))
    except (ValueError, TypeError):
        return {}
    if s is None:
        return {}
    return {
        "shipment": {
            "id": str(s.id),
            "number": s.number,
            "status": str(s.status),
            "customer_id": str(s.customer_id),
            "origin_city": s.origin_city,
            "destination_city": s.destination_city,
            "eta": s.eta.isoformat() if s.eta else None,
            "delay_minutes": s.delay_minutes,
            "tracking_number": s.tracking_number,
        }
    }


async def enqueue(session: AsyncSession, events: list[OutboxEvent]) -> int:
    """One delivery per (event, subscribed endpoint). Called by the relay in its own session."""
    events = [e for e in events if e.topic in TOPICS]
    if not events:
        return 0
    endpoints = list(
        await session.scalars(
            select(WebhookEndpoint).where(
                WebhookEndpoint.tenant_id == events[0].tenant_id, WebhookEndpoint.active.is_(True)
            )
        )
    )
    n = 0
    for e in events:
        targets = [ep for ep in endpoints if subscribed(ep, e.topic)]
        if not targets:
            continue
        data = {"key": e.key, **(e.payload or {})}
        if e.topic.startswith("shipment."):
            data.update(await _shipment_summary(session, e.key))
        body = {
            "id": str(e.id),
            "type": e.topic,
            "created_at": e.created_at.isoformat(),
            "data": data,
        }
        for ep in targets:
            session.add(
                WebhookDelivery(
                    tenant_id=e.tenant_id,
                    endpoint_id=ep.id,
                    event_id=str(e.id),
                    topic=e.topic,
                    body=body,
                )
            )
            n += 1
    await session.commit()
    return n


async def attempt(session: AsyncSession, d: WebhookDelivery, ep: WebhookEndpoint, client) -> None:
    """Sends one delivery now and records the outcome (with the next retry when it failed)."""
    raw = json.dumps(d.body, separators=(",", ":")).encode()
    now = utcnow()
    d.attempts += 1
    reason = unsafe_url_reason(ep.url)
    code, error = None, reason
    if not reason:
        try:
            resp = await client.post(
                ep.url,
                content=raw,
                headers={
                    "Content-Type": "application/json",
                    "User-Agent": "Lanewise-Webhooks/1.0",
                    "Lanewise-Event": d.topic,
                    "Lanewise-Delivery": str(d.id),
                    "Lanewise-Signature": sign(
                        unseal(ep.secret_enc, SECRET_PURPOSE), raw, int(time.time())
                    ),
                },
                timeout=TIMEOUT,
            )
            code = resp.status_code
            error = "" if 200 <= code < 300 else f"HTTP {code}"
        except httpx.HTTPError as exc:
            error = f"{type(exc).__name__}: {exc}"[:300]
    d.last_status_code, d.last_error = code, error
    if not error:
        d.status, d.delivered_at = "succeeded", now
        ep.consecutive_failures = 0
        return
    ep.consecutive_failures += 1
    if ep.consecutive_failures >= DISABLE_AFTER and ep.active:
        ep.active = False
        ep.disabled_reason = f"Switched off after {DISABLE_AFTER} failed deliveries in a row"
    if d.attempts >= MAX_ATTEMPTS:
        d.status = "failed"
    else:
        d.next_attempt_at = now + timedelta(seconds=RETRY_AFTER[d.attempts - 1])


async def deliver_due(session: AsyncSession, limit: int = 50, client=None) -> int:
    """Sends the deliveries that are due (pending, next attempt reached)."""
    rows = list(
        await session.execute(
            select(WebhookDelivery, WebhookEndpoint)
            .join(WebhookEndpoint, WebhookEndpoint.id == WebhookDelivery.endpoint_id)
            .where(
                WebhookDelivery.status == "pending",
                WebhookDelivery.next_attempt_at <= utcnow(),
            )
            .order_by(WebhookDelivery.next_attempt_at)
            .limit(limit)
        )
    )
    if not rows:
        return 0
    own = client is None
    client = client or httpx.AsyncClient(follow_redirects=False)
    try:
        for d, ep in rows:
            if not ep.active:
                d.status, d.last_error = "failed", ep.disabled_reason or "Endpoint switched off"
                continue
            await attempt(session, d, ep, client)
    finally:
        if own:
            await client.aclose()
    await session.commit()
    return len(rows)
