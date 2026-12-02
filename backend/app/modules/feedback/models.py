"""Delivery feedback: what a customer said about a delivery, from its public tracking page."""

import uuid

from sqlalchemy import ForeignKey, Integer, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin


class DeliveryFeedback(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "delivery_feedback"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    # One answer per delivery; answering again replaces it.
    shipment_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("shipments.id", ondelete="CASCADE"), unique=True, index=True
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    driver_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True, index=True)
    rating: Mapped[int] = mapped_column(Integer)  # the delivery, 1 to 5 stars
    nps: Mapped[int | None] = mapped_column(Integer, nullable=True)  # 0-10, optional
    comment: Mapped[str] = mapped_column(String(1000), default="")
