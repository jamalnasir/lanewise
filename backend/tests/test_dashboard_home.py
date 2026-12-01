"""GET /v1/dashboard/home: the Overview page's KPIs, brief, featured load and fleet lists."""

import uuid
from datetime import UTC, datetime, time, timedelta

from httpx import AsyncClient
from sqlalchemy import select

from app.core.db import control_sessionmaker, open_tenant_session, utcnow
from app.modules.ai.models import AgentSuggestion
from app.modules.identity.provisioning import tenant_db_for
from app.modules.shipments.models import RiskLevel, Shipment, ShipmentEvent, ShipmentStatus
from tests.conftest import shipment_payload


async def _db(client: AsyncClient) -> str:
    tenant_id = uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])
    async with control_sessionmaker()() as control:
        return await tenant_db_for(control, tenant_id)


def _payload(customer_id: str, start: datetime, hours: float = 5) -> dict:
    return shipment_payload(
        customer_id,
        pickup={
            "name": "Oakland DC",
            "city": "Oakland",
            "region": "CA",
            "window_start": start.isoformat(),
            "window_end": (start + timedelta(hours=2)).isoformat(),
        },
        delivery={
            "name": "Store 12",
            "city": "San Jose",
            "region": "CA",
            "window_start": (start + timedelta(hours=hours)).isoformat(),
            "window_end": (start + timedelta(hours=hours + 2)).isoformat(),
        },
    )


async def _move(client: AsyncClient, sid: str, *statuses: str) -> None:
    for st in statuses:
        resp = await client.post(f"/v1/shipments/{sid}/transitions", json={"status": st})
        assert resp.status_code == 200, resp.text


async def test_empty_company(client: AsyncClient):
    resp = await client.get("/v1/dashboard/home", params={"tz": "Not/AZone"})
    assert resp.status_code == 200, resp.text
    h = resp.json()
    assert h["time_zone"] == "UTC"  # no company time zone set yet
    k = h["kpis"]
    assert k["active"] == 0 and k["exceptions"] == 0 and k["worst_delay_minutes"] == 0
    assert k["active_last_week"] is None and k["delivered_last_week"] is None
    assert h["featured"] is None and h["on_road"] == [] and h["compliance"] == []
    assert h["brief"]["headline"] == "No loads are on the books right now."
    assert h["brief"]["last_run_at"] is None
    assert len(h["on_time_7d"]) == 7 and all(p["rate"] is None for p in h["on_time_7d"])
    assert h["deliveries_today"] == {"due": 0, "delivered": 0, "on_time": 0, "rate": None}


async def test_home_numbers(client: AsyncClient, other_client: AsyncClient, customer_id: str):
    now = utcnow()
    soon = now - timedelta(hours=1)
    # A load on the road, running late; one delivered today; one still booked.
    late = (
        await client.post("/v1/shipments", json=_payload(customer_id, soon - timedelta(hours=1)))
    ).json()
    done = (await client.post("/v1/shipments", json=_payload(customer_id, soon, hours=0.5))).json()
    booked = (
        await client.post("/v1/shipments", json=_payload(customer_id, now + timedelta(days=2)))
    ).json()
    await _move(client, late["id"], "assigned", "picked_up", "in_transit")
    await _move(client, done["id"], "assigned", "picked_up", "in_transit", "delivered")

    # Fleet: a driver with a medical card expiring, a truck due for service and insurance.
    today = now.date()
    v = (
        await client.post(
            "/v1/vehicles",
            json={
                "code": "V-9",
                "kind": "Day cab",
                "odometer_mi": 81_000,
                "fuel_pct": 64,
                "next_service_on": (today + timedelta(days=3)).isoformat(),
                "insurance_expires_on": (today + timedelta(days=12)).isoformat(),
            },
        )
    ).json()
    d = (
        await client.post(
            "/v1/drivers",
            json={
                "name": "Ana Ruiz",
                "phone": "(510) 555-0199",
                "vehicle_id": v["id"],
                "medical_expires_on": (today + timedelta(days=5)).isoformat(),
                "skip_onboarding": True,
            },
        )
    ).json()
    await client.post("/v1/drivers", json={"name": "New Hire"})  # still onboarding

    db = await _db(client)
    async with open_tenant_session(db) as session:
        s = await session.get(Shipment, uuid.UUID(late["id"]))
        s.delay_minutes, s.risk_level, s.status_note = 35, RiskLevel.HIGH, "traffic on I-880"
        s.driver_id, s.driver_name = uuid.UUID(d["id"]), "Ana Ruiz"
        s.vehicle_id = uuid.UUID(v["id"])
        s.eta = now + timedelta(hours=1)
        picked = await session.scalar(
            select(ShipmentEvent).where(
                ShipmentEvent.shipment_id == s.id,
                ShipmentEvent.status == ShipmentStatus.PICKED_UP,
            )
        )
        picked.occurred_at = now - timedelta(hours=1)  # left an hour ago, arrives in an hour
        session.add(
            AgentSuggestion(
                tenant_id=s.tenant_id,
                agent="customer",
                kind="email_customer",
                dedupe_key="x",
                title="Tell the customer",
                ref=s.number,
                action={"type": "email_customer"},
            )
        )
        # History: a load active a week ago, and one delivered the same weekday by this time.
        day_start = datetime.combine(today, time(0), tzinfo=UTC)
        for n, booked_at, delivered_at in (
            ("SL-1", now - timedelta(days=10), now - timedelta(days=6)),
            ("SL-2", None, day_start - timedelta(days=7) + (now - day_start) / 2),
        ):
            booked_at = booked_at or delivered_at - timedelta(days=1)
            old = Shipment(
                tenant_id=s.tenant_id,
                number=n,
                customer_id=s.customer_id,
                origin_name="A",
                origin_city="Oakland",
                origin_region="CA",
                destination_name="B",
                destination_city="Fremont",
                destination_region="CA",
                pickup_window_start=booked_at,
                pickup_window_end=booked_at,
                delivery_window_start=delivered_at,
                delivery_window_end=delivered_at,
                eta=delivered_at,
                status=ShipmentStatus.DELIVERED,
            )
            old.events = [
                ShipmentEvent(
                    tenant_id=s.tenant_id, status=ShipmentStatus.BOOKED, occurred_at=booked_at
                ),
                ShipmentEvent(
                    tenant_id=s.tenant_id, status=ShipmentStatus.DELIVERED, occurred_at=delivered_at
                ),
            ]
            session.add(old)
        await session.commit()
        assert await session.scalar(select(Shipment.status).where(Shipment.number == "SL-1"))

    h = (await client.get("/v1/dashboard/home", params={"tz": "UTC"})).json()
    k = h["kpis"]
    assert h["time_zone"] == "UTC"
    assert k["active"] == 2 and k["in_transit"] == 1 and k["vehicles_on_road"] == 1
    assert k["delayed"] == 1 and k["worst_delay_minutes"] == 35 and k["at_risk"] == 1
    assert k["delivered_today"] == 1 and k["active_last_week"] == 1
    assert k["delivered_last_week"] == 1
    assert k["exceptions"] >= 2  # the late load, the medical card and the vehicle

    b = h["brief"]
    assert b["affected_loads"] == 1 and b["active_loads"] == 2
    assert b["headline"] == "1 load may miss its window; the other 1 is on plan."
    assert b["causes"][0] == {"label": "Traffic on I-880", "kind": "late", "loads": 1, "share": 1.0}
    assert b["approvals"] == 1 and b["suggestions"][0]["kind"] == "email_customer"
    assert b["suggestions"][0]["agent_label"] == "Customer agent"

    f = h["featured"]
    assert f["shipment"]["id"] == late["id"] and f["flagged_by"] == "Customer agent"
    assert f["driver_phone"] == "(510) 555-0199" and f["vehicle_code"] == "V-9"
    assert f["vehicle_fuel_pct"] == 64 and f["vehicle_odometer_mi"] == 81_000
    assert 0.45 < f["progress"] < 0.55 and f["departed_at"] is not None

    assert [r["number"] for r in h["on_road"]] == [late["number"]]
    assert h["on_road"][0]["delay_minutes"] == 35
    docs = [(c["name"], c["document"], c["days_left"]) for c in h["compliance"]]
    assert docs == [("Ana Ruiz", "Medical card", 5), ("V-9", "Insurance", 12)]
    assert h["attention"] == {"drivers_onboarding": 1, "vehicles_service_due": 1}
    assert h["on_time_7d"][-1]["delivered"] == 1 and h["on_time_7d"][-1]["rate"] == 1.0
    assert booked["status"] == "booked"

    # Another company sees none of it.
    other = (await other_client.get("/v1/dashboard/home")).json()
    assert other["kpis"]["active"] == 0 and other["featured"] is None
