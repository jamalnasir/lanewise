"""Sensor alerts: a sensor on a moving shipment that stops reporting goes offline (once, until
its next reading), low batteries are flagged once per spell, the company sets both limits, and
the people who chose "Sensor alerts" get the emails."""

import uuid
from datetime import timedelta

from httpx import AsyncClient
from sqlalchemy import select

from app.core.db import open_tenant_session, tenant_db_name, utcnow
from app.core.email import get_dev_mailbox
from app.core.outbox import OutboxEvent
from app.core.ratelimit import api_quota
from app.modules.iot import service as iot
from app.modules.iot.models import Device
from app.modules.workspace import notify
from tests.test_inbox import _customer, _shipment
from tests.test_iot import _at, _device, _post


async def _tenant(client: AsyncClient) -> uuid.UUID:
    return uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])


async def _events(t: uuid.UUID, topic: str) -> list[OutboxEvent]:
    async with open_tenant_session(tenant_db_name(t)) as session:
        return list(
            await session.scalars(
                select(OutboxEvent)
                .where(OutboxEvent.topic == topic)
                .order_by(OutboxEvent.created_at)
            )
        )


async def _check(t: uuid.UUID) -> int:
    async with open_tenant_session(tenant_db_name(t)) as session:
        return await iot.check_devices(session)  # the worker's way: no company given


async def _assigned_ago(t: uuid.UUID, device_id: str, minutes: int) -> None:
    """As if the sensor had been put on its shipment that long ago."""
    async with open_tenant_session(tenant_db_name(t)) as session:
        row = await session.get(Device, uuid.UUID(device_id))
        row.assigned_at = utcnow() - timedelta(minutes=minutes)  # type: ignore[union-attr]
        await session.commit()


async def _device_row(t: uuid.UUID, device_id: str) -> Device:
    async with open_tenant_session(tenant_db_name(t)) as session:
        return await session.get(Device, uuid.UUID(device_id))  # type: ignore[return-value]


async def test_a_quiet_sensor_on_a_moving_shipment_goes_offline_once(
    client: AsyncClient, anon: AsyncClient
):
    api_quota.reset()
    t = await _tenant(client)
    c = await _customer(client)
    moving = await _shipment(client, c["id"], "assigned", "picked_up", "in_transit")
    waiting = await _shipment(client, c["id"], "assigned")  # not on the road yet
    d = await _device(client)
    idle = await _device(client, "Spare logger")
    await client.put(f"/v1/iot/devices/{d['id']}/shipment", json={"shipment_id": moving["id"]})
    await client.put(f"/v1/iot/devices/{idle['id']}/shipment", json={"shipment_id": waiting["id"]})
    await _post(anon, d["key"], [{"recorded_at": _at(90), "temperature_c": 4}])
    await _post(anon, idle["key"], [{"recorded_at": _at(300), "temperature_c": 4}])

    await _assigned_ago(t, d["id"], 120)
    await _assigned_ago(t, idle["id"], 400)
    assert await _check(t) == 1  # only the one on a moving shipment
    assert await _check(t) == 0  # once, not every five minutes
    listed = {x["name"]: x for x in (await client.get("/v1/iot/devices")).json()}
    assert listed["Reefer 12 logger"]["offline_since"] is not None
    assert listed["Spare logger"]["offline_since"] is None
    (offline,) = await _events(t, "device.offline")
    assert offline.payload["number"] == moving["number"] and offline.payload["minutes"] >= 90
    events = (await client.get(f"/v1/shipments/{moving['id']}")).json()["events"]
    assert any(
        "Sensor stopped reporting: no reading for 9" in e["description"]
        and "Reefer 12 logger" in e["description"]
        for e in events
    )
    public = (
        await anon.get(f"/v1/public/track/{moving['share_url'].rsplit('/track/', 1)[1]}")
    ).json()
    assert not any("Sensor" in e.get("description", "") for e in public["events"])

    # Its next reading clears it.
    await _post(anon, d["key"], [{"recorded_at": _at(1), "temperature_c": 4}])
    assert (await client.get("/v1/iot/devices")).json()[0]["offline_since"] is None
    assert len(await _events(t, "device.online")) == 1
    events = (await client.get(f"/v1/shipments/{moving['id']}")).json()["events"]
    assert any("Sensor reporting again" in e["description"] for e in events)
    assert await _check(t) == 0


async def test_a_sensor_that_never_reports_and_the_company_limit(
    client: AsyncClient, anon: AsyncClient
):
    t = await _tenant(client)
    c = await _customer(client)
    s = await _shipment(client, c["id"], "assigned", "picked_up", "in_transit")
    d = await _device(client)
    await client.put(f"/v1/iot/devices/{d['id']}/shipment", json={"shipment_id": s["id"]})
    assert await _check(t) == 0  # just put on the shipment

    assert (await client.get("/v1/iot/devices/alert-settings")).json() == {
        "offline_minutes": 60,
        "low_battery_pct": 20,
    }
    bad = await client.put(
        "/v1/iot/devices/alert-settings", json={"offline_minutes": 5, "low_battery_pct": 20}
    )
    assert bad.status_code == 422
    saved = await client.put(
        "/v1/iot/devices/alert-settings", json={"offline_minutes": 15, "low_battery_pct": 25}
    )
    assert saved.status_code == 200, saved.text
    await _assigned_ago(t, d["id"], 20)
    assert await _check(t) == 1
    events = (await client.get(f"/v1/shipments/{s['id']}")).json()["events"]
    assert any("hasn't reported since it joined this shipment" in e["description"] for e in events)

    # Off the shipment and back on: a new trip, a fresh clock.
    await client.put(f"/v1/iot/devices/{d['id']}/shipment", json={"shipment_id": None})
    await client.put(f"/v1/iot/devices/{d['id']}/shipment", json={"shipment_id": s["id"]})
    assert (await _device_row(t, d["id"])).offline_since is None
    assert "Changed when sensors raise alerts" in (await client.get("/v1/audit")).text


async def test_low_battery_is_flagged_once_per_spell(client: AsyncClient, anon: AsyncClient):
    api_quota.reset()
    t = await _tenant(client)
    c = await _customer(client)
    s = await _shipment(client, c["id"], "assigned", "picked_up", "in_transit")
    d = await _device(client)
    await client.put(f"/v1/iot/devices/{d['id']}/shipment", json={"shipment_id": s["id"]})

    async def battery(pct: int, minutes_ago: float) -> bool:
        await _post(anon, d["key"], [{"recorded_at": _at(minutes_ago), "battery_pct": pct}])
        return (await client.get("/v1/iot/devices")).json()[0]["low_battery"]

    assert await battery(25, 50) is False
    assert await battery(18, 40) is True
    assert await battery(22, 30) is True  # still low: no second alert
    assert len(await _events(t, "device.low_battery")) == 1
    assert await battery(31, 20) is False  # charged (10 points above the level)
    assert await battery(15, 10) is True
    alerts = await _events(t, "device.low_battery")
    assert [e.payload["battery_pct"] for e in alerts] == [18, 15]
    assert alerts[0].payload["number"] == s["number"]
    events = (await client.get(f"/v1/shipments/{s['id']}")).json()["events"]
    assert any("Sensor battery low: 18%" in e["description"] for e in events)
    # An older reading doesn't change the device's battery (the newest one counts).
    await _post(anon, d["key"], [{"recorded_at": _at(60), "battery_pct": 90}])
    assert (await client.get("/v1/iot/devices")).json()[0]["last_battery_pct"] == 15


async def test_sensor_alert_emails(client: AsyncClient, anon: AsyncClient, monkeypatch):
    api_quota.reset()
    t = await _tenant(client)
    me = (await client.get("/v1/auth/me")).json()
    c = await _customer(client)
    s = await _shipment(client, c["id"], "assigned", "picked_up", "in_transit")
    await client.put(f"/v1/shipments/{s['id']}/temperature-range", json={"max_c": 8})
    d = await _device(client)
    await client.put(f"/v1/iot/devices/{d['id']}/shipment", json={"shipment_id": s["id"]})
    await _post(
        anon,
        d["key"],
        [
            {"recorded_at": _at(100), "temperature_c": 11.2},
            {"recorded_at": _at(95), "temperature_c": 4, "battery_pct": 12},
        ],
    )
    await _assigned_ago(t, d["id"], 120)
    await _check(t)
    events = [
        *(await _events(t, "shipment.temperature_excursion")),
        *(await _events(t, "device.low_battery")),
        *(await _events(t, "device.offline")),
    ]
    for e in events:
        e.actor_id = None  # sent by the device and the worker, not by this person

    async def members(_control, _t):
        return [(uuid.UUID(me["user"]["id"]), "Owner", me["user"]["email"], "owner")]

    monkeypatch.setattr(notify, "_members", members)
    mailbox = get_dev_mailbox()
    mailbox.messages.clear()
    async with open_tenant_session(tenant_db_name(t)) as session:
        sent = await notify.deliver(session, None, t, events)  # type: ignore[arg-type]
    assert sent == 3
    by_subject = {m.subject: m for m in mailbox.messages}  # the dev mailbox lists newest first
    assert sorted(by_subject) == sorted(
        [
            f"Temperature out of range: {s['number']}",
            "Low battery: Reefer 12 logger (12%)",
            "Sensor offline: Reefer 12 logger",
        ]
    )
    temp = by_subject[f"Temperature out of range: {s['number']}"]
    assert "11.20 °C" in temp.text and "above the 8.00 °C limit" in temp.text
    assert by_subject["Sensor offline: Reefer 12 logger"].link.endswith(f"/shipments/{s['id']}")

    prefs = (await client.get("/v1/notifications/preferences")).json()
    assert "sensor_alerts" in str(prefs)


def test_timeline_keys_fit_their_column():
    from app.modules.shipments.models import Shipment, ShipmentEvent

    limit = ShipmentEvent.__table__.c.external_key.type.length
    s = Shipment(id=uuid.uuid4(), status="in_transit")
    for kind in ("offline", "online", "battery"):
        e = iot._timeline(uuid.uuid4(), s, "x" * 400, kind)
        assert len(e.external_key) <= limit and len(e.description) <= 300  # Postgres enforces
