"""Sensors: device keys, posting readings, temperature ranges and excursions on shipments, the
exceptions list, and what the receiver sees on the public tracking page."""

from datetime import timedelta

from httpx import AsyncClient

from app.core.db import utcnow
from app.core.ratelimit import api_quota
from tests.test_inbox import _customer, _shipment


async def _device(client: AsyncClient, name: str = "Reefer 12 logger") -> dict:
    r = await client.post(
        "/v1/iot/devices", json={"name": name, "serial": "TV-0042", "model": "Tive Solo 5G"}
    )
    assert r.status_code == 201, r.text
    return r.json()


def _at(minutes_ago: float, now=None) -> str:
    return ((now or utcnow()) - timedelta(minutes=minutes_ago)).isoformat()


async def _post(anon: AsyncClient, key: str, readings: list[dict]):
    return await anon.post(
        "/v1/iot/readings", json={"readings": readings}, headers={"Authorization": f"Bearer {key}"}
    )


async def test_devices_post_readings_with_their_own_key(client: AsyncClient, anon: AsyncClient):
    api_quota.reset()
    d = await _device(client)
    assert d["key"].startswith("lwd_") and d["key_prefix"] == d["key"][:12]
    listed = (await client.get("/v1/iot/devices")).json()
    assert [x["name"] for x in listed] == ["Reefer 12 logger"] and "key" not in listed[0]

    assert (
        await anon.post("/v1/iot/readings", json={"readings": [{"recorded_at": _at(1)}]})
    ).status_code == 401
    bad = await _post(anon, "lwd_nope", [{"recorded_at": _at(1), "temperature_c": 4}])
    assert bad.status_code == 401
    # A device key isn't an API key, and an API key isn't a device key.
    assert (
        await anon.get("/v1/shipments", headers={"Authorization": f"Bearer {d['key']}"})
    ).status_code == 401

    when = _at(2)
    ok = await _post(
        anon, d["key"], [{"recorded_at": when, "temperature_c": 4.5, "battery_pct": 81}]
    )
    assert ok.status_code == 200 and ok.json() == {
        "accepted": 1,
        "duplicates": 0,
        "excursions_opened": 0,
    }
    again = await _post(anon, d["key"], [{"recorded_at": when, "temperature_c": 4.5}])
    assert again.json()["duplicates"] == 1  # resending is harmless
    naive = await _post(
        anon, d["key"], [{"recorded_at": "2026-12-03T10:00:00", "temperature_c": 4}]
    )
    assert naive.status_code == 422
    future = await _post(
        anon, d["key"], [{"recorded_at": (utcnow() + timedelta(hours=1)).isoformat()}]
    )
    assert future.status_code == 400 and "device clock" in future.text
    seen = (await client.get("/v1/iot/devices")).json()[0]
    assert seen["last_temperature_c"] == "4.50" and seen["last_battery_pct"] == 81

    # A new key replaces the old one at once; a retired device can't post at all.
    rotated = (await client.post(f"/v1/iot/devices/{d['id']}/rotate-key")).json()
    assert (await _post(anon, d["key"], [{"recorded_at": _at(1)}])).status_code == 401
    assert (await _post(anon, rotated["key"], [{"recorded_at": _at(1)}])).status_code == 200
    await client.delete(f"/v1/iot/devices/{d['id']}")
    assert (await _post(anon, rotated["key"], [{"recorded_at": _at(0.5)}])).status_code == 401
    assert (await client.get("/v1/iot/devices")).json() == []


async def test_only_admins_add_devices_and_companies_stay_apart(
    client: AsyncClient, other_client: AsyncClient, anon: AsyncClient
):
    key = (await client.post("/v1/api-keys", json={"name": "ops", "access": "write"})).json()[
        "secret"
    ]
    anon.headers["Authorization"] = f"Bearer {key}"
    assert (await anon.post("/v1/iot/devices", json={"name": "x"})).status_code == 403
    d = await _device(client)
    assert (await other_client.get("/v1/iot/devices")).json() == []
    assert (
        await other_client.put(f"/v1/iot/devices/{d['id']}/shipment", json={"shipment_id": None})
    ).status_code == 404


async def test_out_of_range_readings_open_an_excursion(client: AsyncClient, anon: AsyncClient):
    api_quota.reset()
    c = await _customer(client)
    s = await _shipment(client, c["id"], "assigned", "picked_up", "in_transit")
    rng = await client.put(
        f"/v1/shipments/{s['id']}/temperature-range", json={"min_c": 2, "max_c": 8}
    )
    assert rng.status_code == 200 and (rng.json()["min_c"], rng.json()["max_c"]) == ("2.00", "8.00")
    bad_range = await client.put(
        f"/v1/shipments/{s['id']}/temperature-range", json={"min_c": 8, "max_c": 2}
    )
    assert bad_range.status_code == 422

    d = await _device(client)
    assigned = await client.put(
        f"/v1/iot/devices/{d['id']}/shipment", json={"shipment_id": s["id"]}
    )
    assert assigned.json()["shipment_number"] == s["number"]

    base = utcnow()
    r = await _post(
        anon,
        d["key"],
        [  # sent out of order on purpose: they're processed by time
            {"recorded_at": _at(30, base), "temperature_c": 6.0},
            {"recorded_at": _at(50, base), "temperature_c": 5.0},
            {"recorded_at": _at(40, base), "temperature_c": 9.4},
            {"recorded_at": _at(35, base), "temperature_c": 10.1},
        ],
    )
    assert r.json() == {"accepted": 4, "duplicates": 0, "excursions_opened": 1}

    record = (await client.get(f"/v1/shipments/{s['id']}/sensors")).json()
    assert record["readings"] == 4 and (record["lowest_c"], record["highest_c"]) == (
        "5.00",
        "10.10",
    )
    assert record["in_range_pct"] == 0.5 and record["minutes_out_of_range"] == 10
    (e,) = record["excursions"]
    assert (e["direction"], e["limit_c"], e["worst_c"]) == ("high", "8.00", "10.10") and e[
        "ended_at"
    ]
    assert [p["temperature_c"] for p in record["points"]] == ["5.00", "9.40", "10.10", "6.00"]

    shipment = (await client.get(f"/v1/shipments/{s['id']}")).json()
    assert (shipment["risk_level"], shipment["risk_source"]) == ("high", "sensor")
    assert any(
        "Temperature 9.40 °C, above the 8.00 °C limit" in ev["description"]
        for ev in shipment["events"]
    )

    exceptions = (await client.get("/v1/exceptions")).json()["items"]
    temp = [x for x in exceptions if x["kind"] == "temperature"]
    assert len(temp) == 1 and temp[0]["severity"] == "critical" and "10.10" in temp[0]["detail"]

    # The receiver sees whether the range was kept, and nothing about the devices.
    public = (await anon.get(f"/v1/public/track/{s['share_url'].rsplit('/track/', 1)[1]}")).json()
    assert public["temperature"] == {
        "min_c": "2.00",
        "max_c": "8.00",
        "readings": 4,
        "kept_in_range": False,
        "minutes_out_of_range": 10,
    }
    # The sensor's timeline entry (which names the device) isn't a public update.
    assert len(public["events"]) == len(
        [e for e in shipment["events"] if "Temperature" not in e["description"]]
    )


async def test_readings_stop_counting_once_delivered(client: AsyncClient, anon: AsyncClient):
    api_quota.reset()
    c = await _customer(client)
    s = await _shipment(client, c["id"], "assigned", "picked_up", "in_transit")
    await client.put(f"/v1/shipments/{s['id']}/temperature-range", json={"max_c": 8})
    d = await _device(client)
    await client.put(f"/v1/iot/devices/{d['id']}/shipment", json={"shipment_id": s["id"]})
    await _post(anon, d["key"], [{"recorded_at": _at(20), "temperature_c": 4}])
    for status in ("out_for_delivery", "delivered"):
        r = await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": status})
        assert r.status_code == 200, r.text
    late = await _post(anon, d["key"], [{"recorded_at": _at(1), "temperature_c": 30}])
    assert late.json()["excursions_opened"] == 0
    assert (await client.get(f"/v1/shipments/{s['id']}/sensors")).json()["readings"] == 1
    joined = await client.put(f"/v1/iot/devices/{d['id']}/shipment", json={"shipment_id": s["id"]})
    assert joined.status_code == 400  # delivered: a sensor can't join it


def _text(pdf: bytes) -> str:
    """The PDF's drawn text as written (its strings escape parentheses)."""
    return pdf.decode("latin-1").replace(r"\(", "(").replace(r"\)", ")")


async def test_temperature_log_pdf(client: AsyncClient, anon: AsyncClient):
    api_quota.reset()
    c = await _customer(client)
    s = await _shipment(client, c["id"], "assigned", "picked_up", "in_transit")
    empty = await client.get(f"/v1/shipments/{s['id']}/temperature-log")
    assert empty.status_code == 200 and empty.content.startswith(b"%PDF-")
    assert b"No temperature readings" in empty.content

    await client.put(f"/v1/shipments/{s['id']}/temperature-range", json={"min_c": 2, "max_c": 8})
    d = await _device(client)
    await client.put(f"/v1/iot/devices/{d['id']}/shipment", json={"shipment_id": s["id"]})
    base = utcnow()
    readings = [
        {"recorded_at": _at(300 - i, base), "temperature_c": 5 + (i % 3) * 0.5, "humidity_pct": 60}
        for i in range(0, 120)
    ]
    readings[50]["temperature_c"] = 9.5  # one stretch too warm
    readings[51]["temperature_c"] = 10.0
    await _post(anon, d["key"], readings)

    r = await client.get(f"/v1/shipments/{s['id']}/temperature-log")
    assert r.status_code == 200 and r.headers["content-type"] == "application/pdf"
    assert f"temperature-log-{s['number']}.pdf" in r.headers["content-disposition"]
    pdf = _text(r.content)
    assert "TEMPERATURE LOG" in pdf and f"Shipment {s['number']}" in pdf
    assert "Out of range 2 min (1 excursion)" in pdf
    assert "35.6 \xb0F to 46.4 \xb0F" in pdf  # the company shows Fahrenheit: 2-8 C
    assert "Too warm" in pdf and "Reefer 12 logger" in pdf and "Tive Solo 5G" in pdf
    assert "Page 3 of 3" in pdf  # 120 readings run onto more pages
    assert pdf.count("(OUT) Tj") == 2

    # Celsius when the company uses it.
    company = (await client.get("/v1/company")).json()
    put = await client.put("/v1/company", json={**company, "temperature_unit": "C"})
    assert put.status_code == 200, put.text
    pdf = _text((await client.get(f"/v1/shipments/{s['id']}/temperature-log")).content)
    assert "2.0 \xb0C to 8.0 \xb0C" in pdf


async def test_a_new_range_rechecks_the_readings_so_far(client: AsyncClient, anon: AsyncClient):
    api_quota.reset()
    c = await _customer(client)
    s = await _shipment(client, c["id"], "assigned", "picked_up", "in_transit")
    d = await _device(client)
    other = await _device(client, "Door logger")
    for x in (d, other):
        await client.put(f"/v1/iot/devices/{x['id']}/shipment", json={"shipment_id": s["id"]})
    base = utcnow()
    await _post(
        anon,
        d["key"],
        [
            {"recorded_at": _at(50, base), "temperature_c": 5.0},
            {"recorded_at": _at(40, base), "temperature_c": 9.4},
            {"recorded_at": _at(35, base), "temperature_c": 10.1},
            {"recorded_at": _at(30, base), "temperature_c": 6.0},
        ],
    )
    await _post(anon, other["key"], [{"recorded_at": _at(45, base), "temperature_c": 1.0}])
    url = f"/v1/shipments/{s['id']}/temperature-range"
    assert (await client.get(f"/v1/shipments/{s['id']}/sensors")).json()["excursions"] == []

    # A range set after the readings: they're checked against it at once, per sensor.
    rec = (await client.put(url, json={"min_c": 2, "max_c": 8})).json()
    found = sorted((e["direction"], e["worst_c"], e["ended_at"] is None) for e in rec["excursions"])
    assert found == [("high", "10.10", False), ("low", "1.00", True)]
    assert rec["minutes_out_of_range"] >= 10
    shipment = (await client.get(f"/v1/shipments/{s['id']}")).json()
    assert (shipment["risk_level"], shipment["risk_source"]) == ("high", "sensor")
    assert any(
        "Temperature range set to 2.0 °C to 8.0 °C: 2 excursions in the 5 readings so far"
        in e["description"]
        for e in shipment["events"]
    )
    kinds = [x["kind"] for x in (await client.get("/v1/exceptions")).json()["items"]]
    assert "temperature" in kinds
    audit = (await client.get("/v1/audit")).text
    assert "Changed a temperature range" in audit
    assert audit.count("A sensor read out of range") == 1  # the door logger is still too cold

    # Saving the same range again changes nothing.
    again = (await client.put(url, json={"min_c": "2.00", "max_c": 8})).json()
    assert len(again["excursions"]) == 2
    events = (await client.get(f"/v1/shipments/{s['id']}")).json()["events"]
    assert sum("Temperature range set" in e["description"] for e in events) == 1

    # A wider range clears them, and the sensor's high risk with them.
    wide = (await client.put(url, json={"min_c": 0, "max_c": 12})).json()
    assert wide["excursions"] == [] and wide["minutes_out_of_range"] == 0
    shipment = (await client.get(f"/v1/shipments/{s['id']}")).json()
    assert shipment["risk_source"] != "sensor" and shipment["risk_level"] == "low"
    kinds = [x["kind"] for x in (await client.get("/v1/exceptions")).json()["items"]]
    assert "temperature" not in kinds
    assert any(
        "all 5 readings so far are within it" in e["description"] for e in shipment["events"]
    )

    # New readings still open excursions the usual way, against the new range.
    r = await _post(anon, d["key"], [{"recorded_at": _at(1, base), "temperature_c": 13}])
    assert r.json()["excursions_opened"] == 1

    # No range: nothing to check.
    none = (await client.put(url, json={"min_c": None, "max_c": None})).json()
    assert none["excursions"] == []
    events = (await client.get(f"/v1/shipments/{s['id']}")).json()["events"]
    assert any("Range removed" in e["description"] for e in events)


def test_chart_points_are_shared_between_sensors():
    import uuid

    from app.modules.iot.models import Reading
    from app.modules.iot.service import downsample_per_device

    busy, quiet = uuid.uuid4(), uuid.uuid4()
    base = utcnow()
    rows = [
        Reading(device_id=busy, recorded_at=base + timedelta(minutes=i), temperature_c=4)
        for i in range(1000)
    ] + [
        Reading(device_id=quiet, recorded_at=base + timedelta(minutes=i * 100), temperature_c=5)
        for i in range(10)
    ]
    picked = downsample_per_device(rows)
    assert len(picked) <= 400
    assert sum(r.device_id == quiet for r in picked) == 10  # the quiet sensor keeps every point
    assert sum(r.device_id == busy for r in picked) == 200  # the busy one its share
    assert [r.recorded_at for r in picked] == sorted(r.recorded_at for r in picked)
    assert downsample_per_device([]) == []
