"""Demo delivery history with real lateness, so the prediction models have something to learn.

The demo's 30 days of completed deliveries (SL-3xxxx) get a believable timeline: a pickup
during the working day, a delivery window set from the lane's drive time, and a delivery time
drawn from causes a dispatcher would recognise. Narrow windows, long lanes and afternoon
pickups run late more often, so the late model can learn the pattern and beat the plain late
rate. Each shipment's delay, ETA and timeline agree with its delivery time (on-time reports
use the delay; the models use the "delivered" timeline entry).

Changes the shipments in place (same ids), so ratings, documents and messages stay attached.
"""

import random
import uuid
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.shipments.models import Shipment, ShipmentEvent, ShipmentStatus

HISTORY_PREFIX = "SL-3"  # the seeded history's shipment numbers
DRIVE_MPH = 42  # Bay Area freight, door to door
HANDLING_HOURS = 0.75  # loading, paperwork and unloading


@dataclass
class History:
    shipments: int
    late: int

    @property
    def late_rate(self) -> float:
        return self.late / self.shipments if self.shipments else 0.0


def late_chance(window_minutes: int, miles: float, pickup_hour: int) -> float:
    """The demo's rule of thumb (estimates, not data from anywhere): tight windows, long lanes
    and afternoon traffic make a late delivery more likely."""
    p = 0.03
    p += {30: 0.20, 60: 0.07}.get(window_minutes, 0.0)
    p += 0.12 if miles >= 60 else 0.04 if miles >= 40 else 0.0
    p += 0.10 if pickup_hour >= 14 else 0.0
    return p


async def seed_delivery_history(session: AsyncSession, tenant_id: uuid.UUID) -> History:
    rng = random.Random(7)
    ships = list(
        await session.scalars(
            select(Shipment)
            .where(
                Shipment.tenant_id == tenant_id,
                Shipment.status == ShipmentStatus.DELIVERED,
                Shipment.number.like(f"{HISTORY_PREFIX}%"),
            )
            .order_by(Shipment.number)
        )
    )
    if not ships:
        return History(0, 0)
    await session.execute(
        delete(ShipmentEvent).where(ShipmentEvent.shipment_id.in_([s.id for s in ships]))
    )
    late = 0
    for s in ships:
        day = s.pickup_window_start.replace(hour=0, minute=0, second=0, microsecond=0)
        pickup = day + timedelta(hours=rng.randint(6, 16), minutes=rng.choice([0, 15, 30, 45]))
        miles = float(s.distance_mi or 20)
        drive = timedelta(hours=miles / DRIVE_MPH + HANDLING_HOURS)
        window = rng.choice([30, 60, 60, 120, 120])
        start = pickup + drive + timedelta(minutes=rng.choice([15, 30, 45]))
        end = start + timedelta(minutes=window)
        if rng.random() < late_chance(window, miles, pickup.hour):
            minutes_late = rng.choice([12, 18, 25, 40, 65, 90])
            delivered = end + timedelta(minutes=minutes_late)
            late += 1
        else:
            minutes_late = 0
            delivered = start + timedelta(minutes=rng.randint(-10, window))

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
