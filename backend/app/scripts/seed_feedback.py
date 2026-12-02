"""Demo delivery feedback: about 45% of the last 60 days' deliveries rated, the way customers
would from the tracking page (mostly good; worse when the load was late)."""

import random
import uuid
from datetime import timedelta

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.modules.feedback.models import DeliveryFeedback
from app.modules.shipments.models import Shipment, ShipmentStatus

COMMENTS = {
    5: ["Right on time, thanks.", "Driver was great at the dock.", ""],
    4: ["Fine overall.", "", "Good, a bit early."],
    3: ["Arrived late, but we were told.", ""],
    2: ["Late again and no heads-up.", "Pallets were stacked badly."],
    1: ["Missed the window by hours."],
}


async def seed_feedback(session: AsyncSession, tenant_id: uuid.UUID) -> int:
    rng = random.Random(11)
    await session.execute(delete(DeliveryFeedback).where(DeliveryFeedback.tenant_id == tenant_id))
    now = utcnow()
    ships = await session.scalars(
        select(Shipment).where(
            Shipment.tenant_id == tenant_id,
            Shipment.status == ShipmentStatus.DELIVERED,
            Shipment.delivery_window_start >= now - timedelta(days=60),
            Shipment.delivery_window_start <= now,
        )
    )
    n = 0
    for s in ships:
        if rng.random() > 0.45:
            continue
        late = s.delay_minutes > 0
        rating = rng.choice([2, 3, 3, 4] if late else [4, 5, 5, 5, 5, 4, 3])
        nps = (
            None
            if rng.random() < 0.25
            else max(0, min(10, {5: 9, 4: 8, 3: 6, 2: 4, 1: 2}[rating] + rng.choice([-1, 0, 0, 1])))
        )
        when = s.delivery_window_end + timedelta(hours=rng.randint(1, 20))
        if when > now:
            when = now - timedelta(minutes=rng.randint(5, 90))
        session.add(
            DeliveryFeedback(
                tenant_id=tenant_id,
                shipment_id=s.id,
                customer_id=s.customer_id,
                driver_id=s.driver_id,
                rating=rating,
                nps=nps,
                comment=rng.choice(COMMENTS[rating]),
                created_at=when,
                updated_at=when,
            )
        )
        n += 1
    await session.commit()
    print(f"seeded {n} delivery ratings")
    return n
