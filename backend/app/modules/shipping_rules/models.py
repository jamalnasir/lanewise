"""Shipping rules: which carrier and service a shipment should go out with.

Rules are checked in order; the first one whose conditions all match a shipment decides which
of its live quotes is recommended (and which are set aside). People can still pick any quote:
a rule recommends, it never buys.
"""

import uuid
from typing import Any

from sqlalchemy import JSON, Boolean, Integer, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin


class ShippingRule(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "shipping_rules"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(120))
    position: Mapped[int] = mapped_column(Integer, default=0)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    # [{"field": "weight_lb", "op": "gte", "value": 150}, ...]; all must match. [] = every shipment.
    conditions: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    # {"select": "cheapest"|"fastest"|"service", "carriers": [...], "max_transit_days": n,
    #  "carrier": "ups", "service_code": "03"}
    action: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
