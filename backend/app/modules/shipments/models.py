import uuid
from datetime import datetime
from decimal import Decimal
from enum import StrEnum

from sqlalchemy import (
    DateTime,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.db import Base, TenantMixin, TimestampMixin, utcnow


class ShipmentStatus(StrEnum):
    DRAFT = "draft"
    BOOKED = "booked"
    ASSIGNED = "assigned"
    PICKED_UP = "picked_up"
    IN_TRANSIT = "in_transit"
    OUT_FOR_DELIVERY = "out_for_delivery"
    DELIVERED = "delivered"
    FAILED = "failed"
    CANCELLED = "cancelled"


class RiskLevel(StrEnum):
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"


class Shipment(TenantMixin, TimestampMixin, Base):
    __tablename__ = "shipments"
    __table_args__ = (UniqueConstraint("tenant_id", "number", name="uq_shipment_tenant_number"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    number: Mapped[str] = mapped_column(String(32), index=True)
    customer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("customers.id"), index=True)
    customer_reference: Mapped[str] = mapped_column(String(80), default="")

    origin_name: Mapped[str] = mapped_column(String(160))
    origin_city: Mapped[str] = mapped_column(String(120))
    origin_region: Mapped[str] = mapped_column(String(40))
    destination_name: Mapped[str] = mapped_column(String(160))
    destination_city: Mapped[str] = mapped_column(String(120))
    destination_region: Mapped[str] = mapped_column(String(40))
    route_label: Mapped[str] = mapped_column(String(80), default="")
    distance_mi: Mapped[int] = mapped_column(Integer, default=0)

    pickup_window_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    pickup_window_end: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    delivery_window_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    delivery_window_end: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    eta: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    pallets: Mapped[int] = mapped_column(Integer, default=0)
    weight_lb: Mapped[int] = mapped_column(Integer, default=0)
    commodity: Mapped[str] = mapped_column(String(120), default="")
    equipment: Mapped[str] = mapped_column(String(60), default="")
    special_instructions: Mapped[str] = mapped_column(Text, default="")

    driver_name: Mapped[str] = mapped_column(String(120), default="")
    vehicle_label: Mapped[str] = mapped_column(String(80), default="")
    carrier: Mapped[str] = mapped_column(String(40), default="")
    service: Mapped[str] = mapped_column(String(60), default="")
    tracking_number: Mapped[str] = mapped_column(String(64), default="", index=True)
    rate_amount: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)

    status: Mapped[ShipmentStatus] = mapped_column(
        String(24), default=ShipmentStatus.DRAFT, index=True
    )
    risk_level: Mapped[RiskLevel] = mapped_column(String(10), default=RiskLevel.LOW, index=True)
    delay_minutes: Mapped[int] = mapped_column(Integer, default=0)
    status_note: Mapped[str] = mapped_column(String(200), default="")

    events: Mapped[list["ShipmentEvent"]] = relationship(
        back_populates="shipment",
        cascade="all, delete-orphan",
        order_by="ShipmentEvent.occurred_at",
        lazy="selectin",
    )


class ShipmentEvent(TenantMixin, Base):
    __tablename__ = "shipment_events"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    shipment_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("shipments.id", ondelete="CASCADE"), index=True
    )
    status: Mapped[ShipmentStatus] = mapped_column(String(24))
    description: Mapped[str] = mapped_column(String(300), default="")
    location: Mapped[str] = mapped_column(String(160), default="")
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    shipment: Mapped[Shipment] = relationship(back_populates="events")
