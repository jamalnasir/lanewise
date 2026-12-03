"""Portal email alerts: the outbox relay emails portal users about their own shipments and
requests (only the alerts they keep on), and a scheduled check tells them once about products
that ran low."""

from httpx import AsyncClient

from app.core.email import get_dev_mailbox
from app.core.ratelimit import login_limiter
from app.entrypoints import worker
from tests.test_inbox import _customer, _shipment
from tests.test_portal import _as, _portal_user, _slug, _stop
from tests.test_warehouse import product, receive, warehouse


def _to(email: str) -> list:
    return [m for m in get_dev_mailbox().messages if m.to == email]


async def test_alerts_follow_events_and_choices(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    login_limiter.reset()
    me = "alerts@retail.example"
    access = await _portal_user(client, anon, customer_id, me)
    other = await _customer(client)
    await _portal_user(client, anon, other["id"], "alerts@harbor.example")
    await client.put("/v1/company", json={"sender_name": "Acme Dispatch"})

    choices = (await anon.get("/v1/portal/alerts", headers=_as(access))).json()
    assert {c["kind"]: c["on"] for c in choices} == {
        "delivered": True,
        "problems": True,
        "requests": True,
        "low_stock": True,
    }
    off = await anon.put("/v1/portal/alerts", json={"delivered": False}, headers=_as(access))
    assert {c["kind"]: c["on"] for c in off.json()}["delivered"] is False

    await worker.relay_once()  # earlier events (sign-up, invitations) out of the way
    get_dev_mailbox().messages.clear()
    delivered = await _shipment(
        client, customer_id, "assigned", "picked_up", "in_transit", "out_for_delivery", "delivered"
    )
    failed = await _shipment(client, customer_id, "assigned", "picked_up", "failed")
    await _shipment(client, other["id"], "assigned", "picked_up", "failed")
    await worker.relay_once()

    mine = _to(me)
    assert [m.subject for m in mine] == [f"Delivery failed: {failed['number']}"]  # delivered: off
    slug = await _slug(client)
    assert mine[0].from_name == "Acme Dispatch"
    assert mine[0].link.endswith(f"/portal/{slug}/shipments/{failed['id']}")
    assert "/alerts" in mine[0].text
    assert delivered["number"] not in " ".join(m.subject for m in get_dev_mailbox().messages)
    theirs = _to("alerts@harbor.example")
    assert len(theirs) == 1 and failed["number"] not in theirs[0].subject  # their own only

    # A request the team declines.
    body = {
        "pickup": _stop("Retail DC", "Oakland", 24),
        "delivery": _stop("Store 9", "Sacramento", 30),
        "weight_lb": 900,
    }
    req = (await anon.post("/v1/portal/booking-requests", json=body, headers=_as(access))).json()
    await client.post(f"/v1/booking-requests/{req['id']}/decline", json={"note": "Full that day"})
    get_dev_mailbox().messages.clear()
    await worker.relay_once()
    (declined,) = _to(me)
    assert declined.subject == f"Not booked: {req['number']}" and "Full that day" in declined.text

    # Turned off: nothing for requests.
    await anon.put("/v1/portal/alerts", json={"requests": False}, headers=_as(access))
    req2 = (await anon.post("/v1/portal/booking-requests", json=body, headers=_as(access))).json()
    await client.post(f"/v1/booking-requests/{req2['id']}/book")
    get_dev_mailbox().messages.clear()
    await worker.relay_once()
    assert _to(me) == []


async def test_low_stock_is_mentioned_once_until_restocked(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    login_limiter.reset()
    me = "stock@retail.example"
    await _portal_user(client, anon, customer_id, me)
    w = await warehouse(client)
    p = await product(client, customer_id, low_stock_at=5)
    await product(client, customer_id, sku="FINE-1", low_stock_at=1)
    await receive(client, p["id"], w["bins"]["A-01-01"], 3)

    get_dev_mailbox().messages.clear()
    await worker.scheduled_notifications_once()
    (first,) = _to(me)
    assert first.subject == "2 products running low"  # FINE-1 has none at all
    assert "MUG-1" in first.text and "3 available" in first.text
    await worker.scheduled_notifications_once()
    assert len(_to(me)) == 1  # not again

    await receive(client, p["id"], w["bins"]["A-01-01"], 10)  # MUG-1 recovers
    await worker.scheduled_notifications_once()
    adj = await client.post(
        "/v1/inventory/adjust",
        json={
            "product_id": p["id"],
            "bin_id": w["bins"]["A-01-01"],
            "quantity": -11,
            "reason": "damaged",
        },
    )
    assert adj.status_code == 200, adj.text
    await worker.scheduled_notifications_once()
    again = _to(me)
    assert len(again) == 2 and again[0].subject == "1 product running low"  # newest first


async def test_sensor_offline_alert_and_temperature_log(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    import uuid

    from app.core.ratelimit import api_quota
    from tests.test_iot import _at, _device, _post
    from tests.test_sensor_alerts import _assigned_ago, _check

    login_limiter.reset()
    api_quota.reset()
    me = "coldchain@retail.example"
    access = await _portal_user(client, anon, customer_id, me)
    s = await _shipment(client, customer_id, "assigned", "picked_up", "in_transit")
    plain = await _shipment(client, customer_id, "assigned", "picked_up", "in_transit")
    other = await _customer(client)
    theirs = await _shipment(client, other["id"], "assigned", "picked_up", "in_transit")
    await client.put(f"/v1/shipments/{s['id']}/temperature-range", json={"min_c": 2, "max_c": 8})
    d = await _device(client)
    await client.put(f"/v1/iot/devices/{d['id']}/shipment", json={"shipment_id": s["id"]})
    await _post(anon, d["key"], [{"recorded_at": _at(90), "temperature_c": 4}])

    # The log: their own shipment with a range and readings only.
    log = await anon.get(f"/v1/portal/shipments/{s['id']}/temperature-log", headers=_as(access))
    assert log.status_code == 200 and log.content.startswith(b"%PDF-")
    assert f"temperature-log-{s['number']}.pdf" in log.headers["content-disposition"]
    for nope in (plain, theirs):
        r = await anon.get(
            f"/v1/portal/shipments/{nope['id']}/temperature-log", headers=_as(access)
        )
        assert r.status_code == 404

    # The sensor goes quiet: the customer hears, without the device's name.
    await worker.relay_once()
    get_dev_mailbox().messages.clear()
    t = uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])
    await _assigned_ago(t, d["id"], 120)
    assert await _check(t) == 1
    await worker.relay_once()
    (alert,) = _to(me)
    assert alert.subject == f"Sensor not reporting: {s['number']}"
    assert "hasn't sent a reading for" in alert.text and "Reefer 12 logger" not in alert.text
