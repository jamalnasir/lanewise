"""Booking requests: a customer asks, from the customer portal, for a shipment to be booked.

Nothing is booked until someone on the team looks at it: booking it creates the shipment
(as booked, for that customer), declining it says why. The customer sees the status.
"""

import uuid
from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from typing import Any

from sqlalchemy import JSON, ForeignKey, Integer, Numeric, String, Text, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin, UtcDateTime


class BookingStatus(StrEnum):
    PENDING = "pending"  # waiting for the team
    BOOKED = "booked"  # the shipment exists
    DECLINED = "declined"  # with a note why
    CANCELLED = "cancelled"  # withdrawn by the customer


class BookingRequest(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "booking_requests"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    number: Mapped[str] = mapped_column(String(20), index=True)  # BR-1001
    customer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("customers.id"), index=True)
    status: Mapped[BookingStatus] = mapped_column(
        String(12), default=BookingStatus.PENDING, index=True
    )
    requested_by_name: Mapped[str] = mapped_column(String(160), default="")
    requested_by_email: Mapped[str] = mapped_column(String(254), default="")
    customer_reference: Mapped[str] = mapped_column(String(80), default="")
    # {name, contact, line1, city, region, postal_code, country, phone, window_start, window_end}
    pickup: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    delivery: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    pallets: Mapped[int] = mapped_column(Integer, default=0)
    weight_lb: Mapped[int] = mapped_column(Integer, default=0)
    length_in: Mapped[Decimal | None] = mapped_column(Numeric(7, 2), nullable=True)
    width_in: Mapped[Decimal | None] = mapped_column(Numeric(7, 2), nullable=True)
    height_in: Mapped[Decimal | None] = mapped_column(Numeric(7, 2), nullable=True)
    commodity: Mapped[str] = mapped_column(String(120), default="")
    notes: Mapped[str] = mapped_column(Text, default="")
    shipment_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("shipments.id", ondelete="SET NULL"), nullable=True
    )
    decided_by_name: Mapped[str] = mapped_column(String(120), default="")
    decided_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    decision_note: Mapped[str] = mapped_column(String(500), default="")
