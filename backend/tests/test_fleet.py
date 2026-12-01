"""Drivers, vehicles, assignment, and the backfill from shipment names."""

import uuid
from datetime import timedelta

from httpx import AsyncClient

from app.core.db import control_sessionmaker, open_tenant_session, utcnow
from app.modules.fleet.backfill import backfill_fleet
from app.modules.identity.provisioning import tenant_db_for
from tests.conftest import shipment_payload


async def make_vehicle(client: AsyncClient, **kw) -> dict:
    body = {"code": "v-184", "kind": "Day cab", "make": "Volvo", "odometer_mi": 120_000} | kw
    resp = await client.post("/v1/vehicles", json=body)
    assert resp.status_code == 201, resp.text
    return resp.json()


async def make_driver(client: AsyncClient, **kw) -> dict:
    resp = await client.post(
        "/v1/drivers",
        json={"name": "Michael Ortiz", "license_class": "CDL-A", "skip_onboarding": True} | kw,
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


async def test_driver_and_vehicle_crud(client: AsyncClient):
    v = await make_vehicle(client)
    assert v["code"] == "V-184" and v["status"] == "in_service" and v["driver"] is None
    auto = await make_vehicle(client, code="", kind="Sprinter")
    assert auto["code"].startswith("V-")
    assert (await client.post("/v1/vehicles", json={"code": "V-184"})).status_code == 409

    soon = (utcnow().date() + timedelta(days=10)).isoformat()  # the API counts in UTC
    d = await make_driver(client, vehicle_id=v["id"], medical_expires_on=soon)
    assert d["code"] == "DRV-2001" and d["vehicle"]["code"] == "V-184"
    assert d["status"] == "available" and d["alerts"] == ["Medical card expires in 10 days"]

    page = (await client.get("/v1/vehicles")).json()
    assert page["counts"]["all"] == 2
    assert (
        next(i for i in page["items"] if i["code"] == "V-184")["driver"]["name"] == "Michael Ortiz"
    )

    patched = await client.patch(f"/v1/drivers/{d['id']}", json={"duty_status": "off_duty"})
    assert patched.json()["status"] == "off_duty"
    shop = await client.patch(f"/v1/vehicles/{v['id']}", json={"status": "in_shop"})
    assert "In the shop" in shop.json()["alerts"]


async def test_assignment_and_live_status(client: AsyncClient, customer_id: str):
    v = await make_vehicle(client)
    d = await make_driver(client, vehicle_id=v["id"])
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    assert s["status"] == "booked"

    resp = await client.put(f"/v1/shipments/{s['id']}/assignment", json={"driver_id": d["id"]})
    assert resp.status_code == 200, resp.text
    a = resp.json()
    assert a["status"] == "assigned" and a["driver_name"] == "Michael Ortiz"
    assert a["vehicle_label"] == "V-184 · Day cab" and a["vehicle_id"] == v["id"]

    detail = (await client.get(f"/v1/drivers/{d['id']}")).json()
    assert detail["status"] == "assigned" and detail["current_shipment"]["number"] == s["number"]
    assert detail["recent_shipments"][0]["id"] == s["id"]

    for st in ("picked_up", "in_transit"):
        await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
    drivers = (await client.get("/v1/drivers")).json()
    assert drivers["counts"]["driving"] == 1
    assert (await client.get("/v1/drivers", params={"status": "driving"})).json()["items"][0][
        "id"
    ] == d["id"]
    # A driver on a load can't be removed; a vehicle out of service can't be assigned.
    assert (await client.delete(f"/v1/drivers/{d['id']}")).status_code == 409
    await client.patch(f"/v1/vehicles/{v['id']}", json={"status": "out_of_service"})
    s2 = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    bad = await client.put(
        f"/v1/shipments/{s2['id']}/assignment", json={"driver_id": d["id"], "vehicle_id": v["id"]}
    )
    assert bad.status_code == 400

    cleared = await client.put(f"/v1/shipments/{s2['id']}/assignment", json={})
    assert cleared.json()["driver_name"] == "" and cleared.json()["status"] == "booked"


async def test_new_shipment_with_fleet_driver(client: AsyncClient, customer_id: str):
    v = await make_vehicle(client)
    d = await make_driver(client)
    body = shipment_payload(customer_id, driver_id=d["id"], vehicle_id=v["id"])
    s = (await client.post("/v1/shipments", json=body)).json()
    assert s["status"] == "assigned" and s["driver_name"] == "Michael Ortiz"
    assert s["vehicle_label"] == "V-184 · Day cab"


async def test_backfill_links_existing_shipments(client: AsyncClient, customer_id: str):
    for name, vehicle in [
        ("Ana Ruiz", "V-300 · Box 26'"),
        ("Ana Ruiz", "V-300 · Box 26'"),
        ("Bo Li", ""),
    ]:
        await client.post(
            "/v1/shipments",
            json=shipment_payload(customer_id, driver_name=name, vehicle_label=vehicle),
        )
    tenant_id = uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])
    async with control_sessionmaker()() as control:
        db_name = await tenant_db_for(control, tenant_id)
    async with open_tenant_session(db_name) as session:
        created = await session.run_sync(lambda s: backfill_fleet(s.connection()))
        await session.commit()
        again = await session.run_sync(lambda s: backfill_fleet(s.connection()))
    assert created == (2, 1) and again == (0, 0)
    drivers = (await client.get("/v1/drivers")).json()["items"]
    ana = next(x for x in drivers if x["name"] == "Ana Ruiz")
    assert ana["vehicle"]["code"] == "V-300" and ana["current_shipment"] is not None
