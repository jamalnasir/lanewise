"""The operations analyst panel: a rules insight from deliveries, and follow-up questions."""

from httpx import AsyncClient

from tests.conftest import shipment_payload


async def _delivered(client: AsyncClient, customer_id: str, late: int = 0) -> dict:
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    for st in ("assigned", "picked_up", "in_transit", "delivered"):
        await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
    if late:
        await client.patch(f"/v1/shipments/{s['id']}", json={"delay_minutes": late})
    return s


async def test_insight_with_no_deliveries(client: AsyncClient):
    data = (await client.get("/v1/analytics/insight", params={"days": 30})).json()
    assert data["engine"] == "rules"
    assert data["contributors"] == []
    assert "No deliveries" in data["answer"]
    assert data["basis"] == "Based on 0 deliveries in the last 30 days"


async def test_ask_without_an_llm_answers_from_the_figures(client: AsyncClient, customer_id: str):
    await _delivered(client, customer_id)
    resp = await client.post("/v1/analytics/ask", json={"question": "How are we doing?"})
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["question"] == "How are we doing?"
    assert data["engine"] == "rules" and "Settings › AI" in data["note"]
    assert (await client.post("/v1/analytics/ask", json={"question": "x"})).status_code == 422


def test_facts_find_the_worst_day_and_the_lanes():
    from datetime import UTC, date, datetime
    from types import SimpleNamespace

    from app.modules.insights.analyst import _Facts

    def load(day: int, late: int, lane=("Oakland", "San Jose"), driver="Ana Ruiz"):
        return SimpleNamespace(
            delivery_window_start=datetime(2026, 11, day, 15, tzinfo=UTC),
            delay_minutes=late,
            origin_city=lane[0],
            destination_city=lane[1],
            driver_name=driver,
        )

    delivered = [load(2, 0), load(2, 40), load(2, 25), load(3, 0), load(3, 12, ("Napa", "Davis"))]
    f = _Facts(delivered, [], 30, date(2026, 11, 3))
    assert f.worst is not None and f.worst[0] == date(2026, 11, 2) and f.worst[2] == 2
    lanes = {c.label: c.count for c in f.contributors()}
    assert lanes == {"Oakland → San Jose": 2, "Napa → Davis": 1}
    text = f.summary()
    assert "On-time fell to 33.3% on Mon 2 Nov: 2 of 3 deliveries were late." in text
    assert "2 of 3 late or failed loads were on Oakland → San Jose" in text
    assert "Late or failed loads by driver: Ana Ruiz: 3." in f.text()


async def test_ask_about_one_shipment_uses_its_record(client: AsyncClient, customer_id: str):
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    for st in ("assigned", "picked_up", "in_transit"):
        await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
    import uuid

    from sqlalchemy import update

    from app.core.db import open_tenant_session, tenant_db_name
    from app.modules.shipments.models import Shipment

    t = uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])
    async with open_tenant_session(tenant_db_name(t)) as session:
        await session.execute(
            update(Shipment).where(Shipment.id == uuid.UUID(s["id"])).values(delay_minutes=47)
        )
        await session.commit()
    resp = await client.post(
        "/v1/analytics/ask",
        json={"question": f"Why is {s['number']} late?", "shipment_id": s["id"], "tz": "UTC"},
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["engine"] == "rules" and data["contributors"] == []
    assert f"{s['number']} (Oakland to San Jose" in data["answer"]
    assert "47 min behind plan" in data["answer"]
    assert "no traffic or GPS feed" in data["answer"]
    assert s["number"] in data["basis"]
    missing = await client.post(
        "/v1/analytics/ask",
        json={"question": "Why?", "shipment_id": "00000000-0000-4000-8000-000000000000"},
    )
    assert missing.status_code == 404
