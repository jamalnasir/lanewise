import uuid
from datetime import datetime
from decimal import Decimal
from enum import StrEnum

from sqlalchemy import (
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.db import TenantBase, TenantMixin, TimestampMixin, UtcDateTime, utcnow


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


class Shipment(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "shipments"
    __table_args__ = (UniqueConstraint("tenant_id", "number", name="uq_shipment_tenant_number"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    number: Mapped[str] = mapped_column(String(32), index=True)
    customer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("customers.id"), index=True)
    customer_reference: Mapped[str] = mapped_column(String(80), default="")

    origin_name: Mapped[str] = mapped_column(String(160))
    origin_line1: Mapped[str] = mapped_column(String(160), default="", server_default="")
    origin_city: Mapped[str] = mapped_column(String(120))
    origin_region: Mapped[str] = mapped_column(String(40))
    origin_postal_code: Mapped[str] = mapped_column(String(20), default="", server_default="")
    origin_country: Mapped[str] = mapped_column(String(2), default="US", server_default="US")
    origin_phone: Mapped[str] = mapped_column(String(30), default="", server_default="")
    destination_name: Mapped[str] = mapped_column(String(160))
    destination_contact: Mapped[str] = mapped_column(String(120), default="", server_default="")
    destination_line1: Mapped[str] = mapped_column(String(160), default="", server_default="")
    destination_city: Mapped[str] = mapped_column(String(120))
    destination_region: Mapped[str] = mapped_column(String(40))
    destination_postal_code: Mapped[str] = mapped_column(String(20), default="", server_default="")
    destination_country: Mapped[str] = mapped_column(String(2), default="US", server_default="US")
    destination_phone: Mapped[str] = mapped_column(String(30), default="", server_default="")
    route_label: Mapped[str] = mapped_column(String(80), default="")
    distance_mi: Mapped[int] = mapped_column(Integer, default=0)

    pickup_window_start: Mapped[datetime] = mapped_column(UtcDateTime())
    pickup_window_end: Mapped[datetime] = mapped_column(UtcDateTime())
    delivery_window_start: Mapped[datetime] = mapped_column(UtcDateTime())
    delivery_window_end: Mapped[datetime] = mapped_column(UtcDateTime())
    eta: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)

    pallets: Mapped[int] = mapped_column(Integer, default=0)
    weight_lb: Mapped[int] = mapped_column(Integer, default=0)
    # Parcel dimensions (inches). Carriers price by dimensional weight when they're given.
    length_in: Mapped[Decimal | None] = mapped_column(Numeric(7, 2), nullable=True)
    width_in: Mapped[Decimal | None] = mapped_column(Numeric(7, 2), nullable=True)
    height_in: Mapped[Decimal | None] = mapped_column(Numeric(7, 2), nullable=True)
    commodity: Mapped[str] = mapped_column(String(120), default="")
    equipment: Mapped[str] = mapped_column(String(60), default="")
    special_instructions: Mapped[str] = mapped_column(Text, default="")

    driver_name: Mapped[str] = mapped_column(String(120), default="")
    vehicle_label: Mapped[str] = mapped_column(String(80), default="")
    # The assigned driver and vehicle (the names above are display copies).
    driver_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("drivers.id", ondelete="SET NULL"), nullable=True, index=True
    )
    vehicle_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("vehicles.id", ondelete="SET NULL"), nullable=True, index=True
    )
    carrier: Mapped[str] = mapped_column(String(40), default="")
    service: Mapped[str] = mapped_column(String(60), default="")
    tracking_number: Mapped[str] = mapped_column(String(64), default="", index=True)
    rate_amount: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    rate_currency: Mapped[str] = mapped_column(String(3), default="USD", server_default="USD")

    # Carrier label (bought through a company carrier account, or a built-in test carrier).
    carrier_account_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("carrier_accounts.id"), nullable=True
    )
    service_code: Mapped[str] = mapped_column(String(40), default="", server_default="")
    carrier_shipment_id: Mapped[str] = mapped_column(String(64), default="", server_default="")
    label_format: Mapped[str] = mapped_column(String(8), default="", server_default="")
    label_key: Mapped[str] = mapped_column(String(300), default="", server_default="")
    label_created_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    label_voided_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    # Commercial invoice filed with the active label (international shipments).
    customs_invoice_key: Mapped[str] = mapped_column(String(300), default="", server_default="")
    tracking_checked_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)

    status: Mapped[ShipmentStatus] = mapped_column(
        String(24), default=ShipmentStatus.DRAFT, index=True
    )
    risk_level: Mapped[RiskLevel] = mapped_column(String(10), default=RiskLevel.LOW, index=True)
    # Who set risk_level: "rules" (the default), "model" (predictions) or "exception" (someone
    # reported a problem). Predictions never lower a risk an exception raised.
    risk_source: Mapped[str] = mapped_column(String(12), default="rules", server_default="rules")
    # From the company's delivery-time models (app.modules.predictions), when they're active.
    predicted_delivery_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    late_probability: Mapped[Decimal | None] = mapped_column(Numeric(5, 4), nullable=True)
    predicted_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    # Cold chain: the temperature the goods must stay within (sensors check it), if any.
    temp_min_c: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
    temp_max_c: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
    delay_minutes: Mapped[int] = mapped_column(Integer, default=0)
    status_note: Mapped[str] = mapped_column(String(200), default="")

    events: Mapped[list["ShipmentEvent"]] = relationship(
        back_populates="shipment",
        cascade="all, delete-orphan",
        order_by="ShipmentEvent.occurred_at",
        lazy="selectin",
    )


class ShipmentEvent(TenantMixin, TenantBase):
    __tablename__ = "shipment_events"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    shipment_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("shipments.id", ondelete="CASCADE"), index=True
    )
    status: Mapped[ShipmentStatus] = mapped_column(String(24))
    description: Mapped[str] = mapped_column(String(300), default="")
    location: Mapped[str] = mapped_column(String(160), default="")
    occurred_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
    # Carrier scans: "carrier:<hash>" so the same scan fetched twice is stored once.
    external_key: Mapped[str | None] = mapped_column(String(80), nullable=True, index=True)

    shipment: Mapped[Shipment] = relationship(back_populates="events")
