"""Demo delivery history with real lateness, so the prediction models have something to learn.

The demo's 30 days of completed deliveries (SL-3xxxx) get a believable timeline: a pickup
during the working day, a delivery window set from the lane's drive time, and a delivery time
worked out from what really slows a load: the plan allows the lane's usual drive and
handling, but afternoon traffic, big loads and the odd incident take longer. So narrow windows,
long lanes and afternoon pickups run late more often, and both models have something real to
learn (beating the lane's usual transit time and the plain late rate). Each shipment's delay,
ETA and timeline agree with its delivery time (on-time reports use the delay; the models use
the "delivered" timeline entry).

Today's delivered demo loads (SL-48xxx and SL-49xxx) get the same treatment, picked up earlier
today and delivered already, so the newest history (which the models are tested on) is as
consistent as the rest.

Changes the shipments in place (same ids), so ratings, documents and messages stay attached.
"""

import random
import uuid
from dataclasses import dataclass
from datetime import UTC, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.modules.shipments.models import Shipment, ShipmentEvent, ShipmentStatus

HISTORY_PREFIX = "SL-3"  # the seeded history's shipment numbers
TODAY_PREFIXES = ("SL-48", "SL-49")  # the seed's loads of today (some delivered already)
DRIVE_MPH = 42  # Bay Area freight, door to door
PLAN_MPH = 52  # what dispatch plans the drive at (a little optimistic, as plans are)
PLAN_HANDLING_HOURS = 0.55  # loading, paperwork and unloading, as planned
ZONE = "America/Los_Angeles"  # the demo company's time zone: pickups in its working day


@dataclass
class History:
    shipments: int
    late: int

    @property
    def late_rate(self) -> float:
        return self.late / self.shipments if self.shipments else 0.0


def actual_hours(miles: float, local_hour: int, pallets: int, rng: random.Random) -> float:
    """How long a load really takes, door to door (the demo's rules of thumb, estimates rather
    than data): afternoon traffic stretches the drive by about a third, every pallet adds a
    little handling, and one load in ten meets an incident (a closed dock, an accident)."""
    traffic = 1.35 if local_hour >= 14 else 1.0
    drive = miles / DRIVE_MPH * traffic * rng.uniform(0.92, 1.12)
    handling = 0.45 + 0.025 * pallets
    incident = rng.uniform(0.5, 1.5) if rng.random() < 0.10 else 0.0
    return drive + handling + incident


async def seed_delivery_history(session: AsyncSession, tenant_id: uuid.UUID) -> History:
    rng = random.Random(7)
    ships = list(
        await session.scalars(
            select(Shipment)
            .where(
                Shipment.tenant_id == tenant_id,
                Shipment.status == ShipmentStatus.DELIVERED,
                Shipment.number.like(f"{HISTORY_PREFIX}%")
                | Shipment.number.like(f"{TODAY_PREFIXES[0]}%")
                | Shipment.number.like(f"{TODAY_PREFIXES[1]}%"),
            )
            .order_by(Shipment.number)
        )
    )
    if not ships:
        return History(0, 0)
    now = utcnow().replace(second=0, microsecond=0)
    await session.execute(
        delete(ShipmentEvent).where(ShipmentEvent.shipment_id.in_([s.id for s in ships]))
    )
    zone = ZoneInfo(ZONE)
    late = 0
    for s in ships:
        miles = float(s.distance_mi or 20)
        pallets = int(s.pallets or 6)
        window = rng.choice([30, 30, 60, 60, 120])
        slack = timedelta(minutes=rng.choice([0, 10, 20]))
        if s.number.startswith(TODAY_PREFIXES):  # picked up earlier today
            local = now.astimezone(zone) - timedelta(hours=rng.uniform(3, 7))
        else:
            local = s.pickup_window_start.astimezone(zone).replace(
                hour=rng.randint(6, 16), minute=rng.choice([0, 15, 30, 45]), second=0
            )
        pickup = local.astimezone(UTC).replace(second=0, microsecond=0)
        # The plan: the lane's drive time and the usual handling, then the window.
        planned = timedelta(hours=miles / PLAN_MPH + PLAN_HANDLING_HOURS) + slack
        start = (pickup + planned).replace(second=0, microsecond=0)
        end = start + timedelta(minutes=window)
        # What happened: no earlier than just before the window opens.
        arrived = pickup + timedelta(hours=actual_hours(miles, local.hour, pallets, rng))
        delivered = max(arrived, start - timedelta(minutes=10))
        if s.number.startswith(TODAY_PREFIXES) and delivered > now - timedelta(minutes=10):
            shift = delivered - (now - timedelta(minutes=10))  # delivered already, not later
            pickup, start, end, delivered = (x - shift for x in (pickup, start, end, delivered))
        delivered = delivered.replace(second=0, microsecond=0)
        minutes_late = max(0, int((delivered - end).total_seconds() // 60))
        # Whole minutes: late by at least one, or on time (a few seconds over isn't late).
        delivered = end + timedelta(minutes=minutes_late) if minutes_late else min(delivered, end)
        late += minutes_late > 0

        s.pickup_window_start, s.pickup_window_end = pickup, pickup + timedelta(hours=2)
        s.delivery_window_start, s.delivery_window_end = start, end
        s.eta = delivered
        s.delay_minutes = minutes_late
        picked_up = pickup + timedelta(minutes=rng.randint(0, 25))
        session.add_all(
            [
                ShipmentEvent(
                    tenant_id=tenant_id,
                    shipment_id=s.id,
                    status=ShipmentStatus.BOOKED,
                    description="Shipment booked",
                    occurred_at=pickup - timedelta(days=1),
                ),
                ShipmentEvent(
                    tenant_id=tenant_id,
                    shipment_id=s.id,
                    status=ShipmentStatus.PICKED_UP,
                    description="Picked up",
                    location=s.origin_city,
                    occurred_at=picked_up,
                ),
                ShipmentEvent(
                    tenant_id=tenant_id,
                    shipment_id=s.id,
                    status=ShipmentStatus.DELIVERED,
                    description=f"Delivered, {minutes_late} min after the window"
                    if minutes_late
                    else "Delivered",
                    location=s.destination_city,
                    occurred_at=delivered,
                ),
            ]
        )
    await session.commit()
    return History(len(ships), late)


async def train_models(session: AsyncSession, tenant_id: uuid.UUID) -> str:
    """Trains the prediction models on the history now (the worker would within a day) and
    scores the shipments on their way, so the demo shows predictions at once."""
    from app.modules.predictions import scoring, training

    result = await training.train(session, tenant_id)
    if not result.models:
        return f"models not trained: {result.note}"
    scored = await scoring.score_shipments(session, tenant_id)
    parts = [f"{m.kind} {'used' if m.active else 'not used'} ({m.metrics})" for m in result.models]
    return f"trained on {result.examples} deliveries: {'; '.join(parts)}; scored {scored} shipments"
