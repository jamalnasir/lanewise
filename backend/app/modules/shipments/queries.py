"""Public read interface of the shipments module for other modules."""

import uuid
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.modules.shipments.models import Shipment, ShipmentStatus
from app.modules.shipments.state import ACTIVE_STATUSES


@dataclass(frozen=True)
class CustomerShipmentStats:
    active: int
    completed: int
    on_time_rate: float | None
    revenue_30d: Decimal = Decimal(0)  # charges on loads delivered in the last 30 days
    revenue_prev_30d: Decimal = Decimal(0)  # the 30 days before that


async def stats_by_customer(
    session: AsyncSession, tenant_id: uuid.UUID, customer_ids: list[uuid.UUID]
) -> dict[uuid.UUID, CustomerShipmentStats]:
    # Read-model aggregation. At scale this moves to an analytics projection fed by events.
    if not customer_ids:
        return {}
    delivered = Shipment.status == ShipmentStatus.DELIVERED
    now = utcnow()
    recent = delivered & (Shipment.delivery_window_start >= now - timedelta(days=30))
    before = (
        delivered
        & (Shipment.delivery_window_start >= now - timedelta(days=60))
        & (Shipment.delivery_window_start < now - timedelta(days=30))
    )
    rows = await session.execute(
        select(
            Shipment.customer_id,
            func.sum(case((Shipment.status.in_(ACTIVE_STATUSES), 1), else_=0)),
            func.sum(case((delivered, 1), else_=0)),
            func.sum(case((delivered & (Shipment.delay_minutes == 0), 1), else_=0)),
            func.sum(case((recent, func.coalesce(Shipment.rate_amount, 0)), else_=0)),
            func.sum(case((before, func.coalesce(Shipment.rate_amount, 0)), else_=0)),
        )
        .where(Shipment.tenant_id == tenant_id, Shipment.customer_id.in_(customer_ids))
        .group_by(Shipment.customer_id)
    )
    result = {}
    for cid, active, done, on_time, rev, rev_prev in rows:
        done = int(done or 0)
        result[cid] = CustomerShipmentStats(
            active=int(active or 0),
            completed=done,
            on_time_rate=round(int(on_time or 0) / done, 3) if done else None,
            revenue_30d=Decimal(str(rev or 0)),
            revenue_prev_30d=Decimal(str(rev_prev or 0)),
        )
    return result
