"""What the delivery-time models look at, built the same way for training and for predicting.

A shipment becomes one row: where it goes (origin, destination, region pair, distance), for
whom, how (carrier, service, equipment), what (weight, pallets) and when (weekday and hour of
the pickup window, how long the windows are). The targets come from what really happened:
the "delivered" event's time.
"""

import io
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import joblib
import numpy as np
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.shipments.models import Shipment, ShipmentEvent, ShipmentStatus

CATEGORICAL = [
    "origin",
    "destination",
    "region_pair",
    "customer",
    "carrier",
    "service",
    "equipment",
]
NUMERIC = [
    "distance_mi",
    "weight_lb",
    "pallets",
    "pickup_weekday",
    "pickup_hour",
    "window_hours",
    "planned_hours",
]
COLUMNS = CATEGORICAL + NUMERIC


def _place(city: str, region: str) -> str:
    return f"{(city or '').strip().lower()}|{(region or '').strip().lower()}"


def row(s: Shipment, *, carrier: str | None = None, service: str | None = None) -> dict[str, Any]:
    """The model's view of a shipment. carrier/service override them (scoring a rate quote)."""
    start = s.pickup_window_start
    return {
        "origin": _place(s.origin_city, s.origin_region),
        "destination": _place(s.destination_city, s.destination_region),
        "region_pair": f"{(s.origin_region or '').lower()}>{(s.destination_region or '').lower()}",
        "customer": str(s.customer_id),
        "carrier": (carrier if carrier is not None else s.carrier or "").lower(),
        "service": (service if service is not None else s.service or "").lower(),
        "equipment": (s.equipment or "").lower(),
        "distance_mi": float(s.distance_mi or 0),
        "weight_lb": float(s.weight_lb or 0),
        "pallets": float(s.pallets or 0),
        "pickup_weekday": float(start.weekday()),
        "pickup_hour": float(start.hour),
        "window_hours": (s.delivery_window_end - s.delivery_window_start).total_seconds() / 3600,
        "planned_hours": (s.delivery_window_end - start).total_seconds() / 3600,
    }


@dataclass
class Example:
    shipment: Shipment
    delivered_at: datetime

    @property
    def transit_hours(self) -> float:
        return (self.delivered_at - self.shipment.pickup_window_start).total_seconds() / 3600

    @property
    def late(self) -> bool:
        return self.delivered_at > self.shipment.delivery_window_end


async def history(session: AsyncSession, t: uuid.UUID) -> list[Example]:
    """Delivered shipments with their real delivery time, oldest pickup first."""
    delivered = (
        select(ShipmentEvent.shipment_id, func.min(ShipmentEvent.occurred_at).label("at"))
        .where(ShipmentEvent.tenant_id == t, ShipmentEvent.status == ShipmentStatus.DELIVERED)
        .group_by(ShipmentEvent.shipment_id)
        .subquery()
    )
    rows = await session.execute(
        select(Shipment, delivered.c.at)
        .join(delivered, delivered.c.shipment_id == Shipment.id)
        .where(Shipment.tenant_id == t, Shipment.status == ShipmentStatus.DELIVERED)
        .order_by(Shipment.pickup_window_start)
    )
    out = []
    for s, at in rows.all():
        if at is not None and at > s.pickup_window_start:  # drop impossible records
            out.append(Example(s, at))
    return out


def matrix(rows: list[dict[str, Any]], encoder) -> np.ndarray:
    """Categoricals through the fitted encoder (unknown -> -1, which the trees treat as
    missing), numerics as they are."""
    cats = np.array([[r[c] for c in CATEGORICAL] for r in rows], dtype=object)
    nums = np.array([[r[c] for c in NUMERIC] for r in rows], dtype=float)
    return np.hstack([encoder.transform(cats), nums])


def dumps(obj: Any) -> bytes:
    buf = io.BytesIO()
    joblib.dump(obj, buf, compress=3)
    return buf.getvalue()


def loads(blob: bytes) -> Any:
    # Only blobs this app trained and stored in the company's own database are ever loaded.
    return joblib.load(io.BytesIO(blob))
