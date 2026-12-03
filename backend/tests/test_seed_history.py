"""The demo delivery history: real lateness that agrees with each shipment's delay, timeline and
ETA, re-runnable in place, and enough of it for both prediction models to train."""

import uuid

from httpx import AsyncClient
from sqlalchemy import select

from app.core.db import open_tenant_session, tenant_db_name
from app.modules.shipments.models import Shipment, ShipmentEvent, ShipmentStatus
from app.scripts import seed, seed_store
from app.scripts.seed_history import actual_hours, seed_delivery_history, train_models


async def _history(t: uuid.UUID) -> list[tuple[Shipment, list[ShipmentEvent]]]:
    async with open_tenant_session(tenant_db_name(t)) as session:
        ships = list(
            await session.scalars(
                select(Shipment)
                .where(
                    Shipment.status == ShipmentStatus.DELIVERED,
                    Shipment.number.like("SL-3%")
                    | Shipment.number.like("SL-48%")
                    | Shipment.number.like("SL-49%"),
                )
                .order_by(Shipment.number)
            )
        )
        events = list(
            await session.scalars(
                select(ShipmentEvent).where(ShipmentEvent.shipment_id.in_([s.id for s in ships]))
            )
        )
    by: dict = {}
    for e in events:
        by.setdefault(e.shipment_id, []).append(e)
    return [(s, by.get(s.id, [])) for s in ships]


async def test_history_has_real_lateness_and_trains_the_models(client: AsyncClient, monkeypatch):
    t = uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])
    monkeypatch.setattr(seed, "DEMO_TENANT_ID", t)
    monkeypatch.setattr(seed_store, "T", t)
    async with open_tenant_session(tenant_db_name(t)) as session:
        await seed.seed_business(session)
        h = await seed_delivery_history(session, t)
    assert h.shipments >= 200
    assert 0.06 <= h.late_rate <= 0.30, h.late_rate

    first = await _history(t)
    for s, events in first:
        delivered = [e for e in events if e.status == ShipmentStatus.DELIVERED]
        assert len(delivered) == 1 and s.status == ShipmentStatus.DELIVERED
        at = delivered[0].occurred_at
        late = at > s.delivery_window_end
        assert (s.delay_minutes > 0) == late  # on-time reports and the models agree
        assert s.eta == at and s.pickup_window_start < at
    assert sum(s.delay_minutes > 0 for s, _ in first) == h.late

    # In place: the same shipments, the same result.
    async with open_tenant_session(tenant_db_name(t)) as session:
        again = await seed_delivery_history(session, t)
    assert again.late == h.late
    assert [s.id for s, _ in await _history(t)] == [s.id for s, _ in first]

    async with open_tenant_session(tenant_db_name(t)) as session:
        summary = await train_models(session, t)
    trained_on = int(summary.split()[2])  # the history and today's delivered loads
    assert trained_on >= h.shipments, summary
    assert "late used" in summary and "transit used" in summary, summary  # both beat baseline
    models = (await client.get("/v1/predictions/models")).json()
    assert {m["kind"] for m in models["models"] if m["active"]} >= {"late"}


def test_lateness_has_causes():
    import random

    def avg(miles: float, hour: int, pallets: int) -> float:
        rng = random.Random(3)
        return sum(actual_hours(miles, hour, pallets, rng) for _ in range(500)) / 500

    assert avg(81, 15, 10) > avg(81, 9, 10) + 0.4  # afternoon traffic on a long lane
    assert avg(24, 9, 24) > avg(24, 9, 2) + 0.4  # a big load takes longer to handle


async def test_risk_reasons_from_now_and_history(client: AsyncClient, monkeypatch):
    from datetime import timedelta

    from app.core.db import utcnow

    t = uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])
    monkeypatch.setattr(seed, "DEMO_TENANT_ID", t)
    monkeypatch.setattr(seed_store, "T", t)
    async with open_tenant_session(tenant_db_name(t)) as session:
        await seed.seed_business(session)
        await seed_delivery_history(session, t)
        # A load on the slowest lane, with a tight window, picked up mid-afternoon (Pacific).
        s = await session.scalar(
            select(Shipment).where(
                Shipment.status == ShipmentStatus.IN_TRANSIT,
                Shipment.origin_city == "Oakland",
                Shipment.destination_city == "Sacramento",
            )
        )
        assert s is not None
        start = utcnow().replace(hour=23, minute=0, second=0, microsecond=0)  # 3 PM Pacific
        s.pickup_window_start, s.pickup_window_end = start, start + timedelta(hours=2)
        s.delivery_window_start = start + timedelta(hours=2, minutes=30)
        s.delivery_window_end = s.delivery_window_start + timedelta(minutes=30)
        s.delay_minutes = 25
        sid = s.id
        await session.commit()

    r = await client.get(f"/v1/shipments/{sid}/risk-reasons")
    assert r.status_code == 200, r.text
    why = r.json()
    assert why["deliveries"] >= 280 and 5 < why["overall_late_pct"] < 30
    kinds = [x["kind"] for x in why["reasons"]]
    assert kinds[0] == "now" and "25 min after the delivery window" in why["reasons"][0]["text"]
    history = [x for x in why["reasons"] if x["kind"] == "history"]
    assert 1 <= len(history) <= 3
    texts = " ".join(x["text"] for x in history)
    assert "Oakland → Sacramento lane" in texts or "30 minutes or less" in texts
    for x in history:  # each one clearly worse than usual, with enough deliveries behind it
        assert x["deliveries"] >= 8 and x["late_pct"] >= why["overall_late_pct"] * 1.5

    # A reported problem comes first, in its own words.
    reported = await client.post(
        "/v1/exceptions/reported",
        json={
            "shipment_id": str(sid),
            "type": "damage",
            "severity": "high",
            "description": "Pallet shifted at the scale",
            "mark_at_risk": True,
        },
    )
    assert reported.status_code == 201, reported.text
    why = (await client.get(f"/v1/shipments/{sid}/risk-reasons")).json()
    assert (
        why["reasons"][0]["text"] == "A problem was reported (damage: Pallet shifted at the scale)"
    )
