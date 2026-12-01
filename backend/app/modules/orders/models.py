"""Sales channels and the orders imported from them (company database).

A Shopify store is connected with the client ID and secret of an app the merchant created in
their own Shopify Dev Dashboard; they are encrypted like carrier credentials and never returned.
Imported orders become shipments on request; buying the label sends the tracking number back
to the store as a fulfillment.
"""

import uuid
from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from typing import Any

from sqlalchemy import JSON, ForeignKey, Numeric, String, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin, UtcDateTime


class ShopifyStore(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "shopify_stores"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    shop_domain: Mapped[str] = mapped_column(String(120), index=True)  # x.myshopify.com
    name: Mapped[str] = mapped_column(String(120))
    credentials_enc: Mapped[str] = mapped_column(String(2000))
    # The Lanewise customer the store's shipments are booked for.
    customer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("customers.id"))
    # Ship-from address used for every order from this store.
    origin_name: Mapped[str] = mapped_column(String(160))
    origin_line1: Mapped[str] = mapped_column(String(160))
    origin_city: Mapped[str] = mapped_column(String(120))
    origin_region: Mapped[str] = mapped_column(String(40))
    origin_postal_code: Mapped[str] = mapped_column(String(20))
    origin_country: Mapped[str] = mapped_column(String(2), default="US")
    origin_phone: Mapped[str] = mapped_column(String(30), default="")
    notify_customer: Mapped[bool] = mapped_column(default=True)  # Shopify's shipping email
    is_active: Mapped[bool] = mapped_column(default=True)
    last_synced_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    last_error: Mapped[str] = mapped_column(String(500), default="")


class OrderStatus(StrEnum):
    OPEN = "open"  # waiting to ship
    SHIPPED = "shipped"  # label bought in Lanewise
    CLOSED = "closed"  # fulfilled or cancelled in Shopify itself


class FulfillmentStatus(StrEnum):
    NONE = ""
    SENT = "sent"  # tracking number is on the Shopify order
    FAILED = "failed"  # retried by the worker and from the Orders page


class ChannelOrder(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "channel_orders"
    __table_args__ = (UniqueConstraint("store_id", "external_id", name="uq_order_store_external"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    store_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("shopify_stores.id", ondelete="CASCADE"), index=True
    )
    external_id: Mapped[str] = mapped_column(String(80))  # gid://shopify/Order/...
    number: Mapped[str] = mapped_column(String(40), index=True)  # "#1001"
    placed_at: Mapped[datetime] = mapped_column(UtcDateTime())
    email: Mapped[str] = mapped_column(String(254), default="")
    ship_name: Mapped[str] = mapped_column(String(160), default="")
    ship_company: Mapped[str] = mapped_column(String(160), default="")
    ship_line1: Mapped[str] = mapped_column(String(160), default="")
    ship_line2: Mapped[str] = mapped_column(String(160), default="")
    ship_city: Mapped[str] = mapped_column(String(120), default="")
    ship_region: Mapped[str] = mapped_column(String(40), default="")
    ship_postal_code: Mapped[str] = mapped_column(String(20), default="")
    ship_country: Mapped[str] = mapped_column(String(2), default="")
    ship_phone: Mapped[str] = mapped_column(String(30), default="")
    total_amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=Decimal(0))
    currency: Mapped[str] = mapped_column(String(3), default="USD")
    weight_lb: Mapped[Decimal] = mapped_column(Numeric(10, 3), default=Decimal(0))
    # [{title, sku, quantity, unit_price, weight_lb, hs_code, origin_country}]
    items: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    status: Mapped[OrderStatus] = mapped_column(String(20), default=OrderStatus.OPEN, index=True)
    shipment_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("shipments.id", ondelete="SET NULL"), nullable=True, index=True
    )
    fulfillment_id: Mapped[str] = mapped_column(String(80), default="")
    fulfillment_status: Mapped[FulfillmentStatus] = mapped_column(
        String(20), default=FulfillmentStatus.NONE
    )
    fulfillment_error: Mapped[str] = mapped_column(String(500), default="")
    fulfilled_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
