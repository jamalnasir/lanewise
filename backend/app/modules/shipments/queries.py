"""Public read interface of the shipments module for other modules."""

import uuid
from dataclasses import dataclass

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.shipments.models import Shipment, ShipmentStatus
from app.modules.shipments.state import ACTIVE_STATUSES


@dataclass(frozen=True)
class CustomerShipmentStats:
    active: int
    completed: int
    on_time_rate: float | None


async def stats_by_customer(
    session: AsyncSession, tenant_id: uuid.UUID, customer_ids: list[uuid.UUID]
) -> dict[uuid.UUID, CustomerShipmentStats]:
    # Read-model aggregation. At scale this moves to an analytics projection fed by events.
    if not customer_ids:
        return {}
    delivered = Shipment.status == ShipmentStatus.DELIVERED
    rows = await session.execute(
        select(
            Shipment.customer_id,
            func.sum(case((Shipment.status.in_(ACTIVE_STATUSES), 1), else_=0)),
            func.sum(case((delivered, 1), else_=0)),
            func.sum(case((delivered & (Shipment.delay_minutes == 0), 1), else_=0)),
        )
        .where(Shipment.tenant_id == tenant_id, Shipment.customer_id.in_(customer_ids))
        .group_by(Shipment.customer_id)
    )
    result = {}
    for cid, active, done, on_time in rows:
        done = int(done or 0)
        result[cid] = CustomerShipmentStats(
            active=int(active or 0),
            completed=done,
            on_time_rate=round(int(on_time or 0) / done, 3) if done else None,
        )
    return result
