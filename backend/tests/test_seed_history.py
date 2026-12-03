"""The demo delivery history: real lateness that agrees with each shipment's delay, timeline and
ETA, re-runnable in place, and enough of it for both prediction models to train."""

import uuid

from httpx import AsyncClient
from sqlalchemy import select

from app.core.db import open_tenant_session, tenant_db_name
from app.modules.shipments.models import Shipment, ShipmentEvent, ShipmentStatus
from app.scripts import seed, seed_store
from app.scripts.seed_history import late_chance, seed_delivery_history, train_models


async def _history(t: uuid.UUID) -> list[tuple[Shipment, list[ShipmentEvent]]]:
    async with open_tenant_session(tenant_db_name(t)) as session:
        ships = list(
            await session.scalars(
                select(Shipment).where(Shipment.number.like("SL-3%")).order_by(Shipment.number)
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
    assert 0.08 <= h.late_rate <= 0.25, h.late_rate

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
    assert late_chance(30, 81, 15) > late_chance(120, 12, 8) * 5
