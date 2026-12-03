"""Warehouse (company database): where customers' stock is, how it moves, and the work done
on it. Lanewise works as a 3PL here: every product belongs to one customer.

    Warehouse  a company location (workspace Location) used to store stock, with its bins
    Bin        a shelf position, e.g. "A-01-03"; stock is counted per product per bin
    Product    a customer's item: SKU (unique per customer), barcode, size and weight
    StockLevel on-hand quantity of one product in one bin (never negative)
    Movement   the ledger: every change to a StockLevel, with why and who; never edited
    PickList   the bins and quantities to collect for one store order, then packed
    CycleCount a scheduled recount of some bins; differences become adjustments

On hand comes only from movements. "Reserved" is what open store orders have sold but not
yet picked; "available" (sellable) = on hand - reserved. Available is what stores are told.
"""

import uuid
from datetime import datetime
from decimal import Decimal
from enum import StrEnum

from sqlalchemy import JSON, ForeignKey, Integer, Numeric, String, UniqueConstraint, Uuid, false
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin, UtcDateTime, utcnow


class Warehouse(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "warehouses"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    location_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("locations.id"), index=True)
    code: Mapped[str] = mapped_column(String(12))  # short, printed on pick lists: "OAK"
    # Every bin should be counted at least this often (cycle counts); 0 = no schedule.
    count_every_days: Mapped[int] = mapped_column(Integer, default=90)
    is_active: Mapped[bool] = mapped_column(default=True)


class Bin(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "bins"
    __table_args__ = (UniqueConstraint("warehouse_id", "code", name="uq_bin_warehouse_code"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    warehouse_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("warehouses.id", ondelete="CASCADE"), index=True
    )
    code: Mapped[str] = mapped_column(String(30))  # sorts in walking order: "A-01-03"
    zone: Mapped[str] = mapped_column(String(40), default="")
    is_active: Mapped[bool] = mapped_column(default=True)
    last_counted_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)


class Product(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "products"
    __table_args__ = (UniqueConstraint("customer_id", "sku", name="uq_product_customer_sku"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    customer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("customers.id"), index=True)
    sku: Mapped[str] = mapped_column(String(64))
    name: Mapped[str] = mapped_column(String(200))
    barcode: Mapped[str] = mapped_column(String(64), default="", index=True)  # UPC/EAN/GTIN
    weight_lb: Mapped[Decimal] = mapped_column(Numeric(10, 3), default=Decimal(0))
    length_in: Mapped[Decimal] = mapped_column(Numeric(8, 2), default=Decimal(0))
    width_in: Mapped[Decimal] = mapped_column(Numeric(8, 2), default=Decimal(0))
    height_in: Mapped[Decimal] = mapped_column(Numeric(8, 2), default=Decimal(0))
    unit_value: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=Decimal(0))
    hs_code: Mapped[str] = mapped_column(String(10), default="")
    origin_country: Mapped[str] = mapped_column(String(2), default="")
    low_stock_at: Mapped[int] = mapped_column(Integer, default=0)  # alert when available <= this
    # A kit (bundle) is sold as one SKU but made of other products (KitComponent). It has no
    # stock of its own: what's available is what its components can make.
    is_kit: Mapped[bool] = mapped_column(default=False, server_default=false())
    is_active: Mapped[bool] = mapped_column(default=True)
    # When stock last changed: stores are re-synced after this.
    stock_changed_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)


class KitComponent(TenantMixin, TenantBase):
    """One line of a kit: `quantity` of `component_id` go into each `kit_id`."""

    __tablename__ = "kit_components"
    __table_args__ = (UniqueConstraint("kit_id", "component_id", name="uq_kit_component"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    kit_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("products.id", ondelete="CASCADE"), index=True
    )
    component_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("products.id", ondelete="CASCADE"), index=True
    )
    quantity: Mapped[int] = mapped_column(Integer, default=1)


class StockLevel(TenantMixin, TenantBase):
    __tablename__ = "stock_levels"
    __table_args__ = (UniqueConstraint("product_id", "bin_id", name="uq_stock_product_bin"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    product_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("products.id", ondelete="CASCADE"), index=True
    )
    bin_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("bins.id"), index=True)
    quantity: Mapped[int] = mapped_column(Integer, default=0)


class MovementKind(StrEnum):
    RECEIVE = "receive"  # into stock from a delivery
    ADJUST = "adjust"  # damage, loss, found, correction (with a reason)
    TRANSFER = "transfer"  # bin to bin (two rows: out and in)
    PICK = "pick"  # out of a bin for an order
    UNPICK = "unpick"  # a cancelled pick list puts it back
    COUNT = "count"  # a cycle count's difference


class Movement(TenantMixin, TenantBase):
    """One change to stock. Never updated or deleted: the history is the audit trail."""

    __tablename__ = "stock_movements"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    product_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("products.id", ondelete="CASCADE"), index=True
    )
    bin_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("bins.id"), index=True)
    kind: Mapped[MovementKind] = mapped_column(String(20), index=True)
    quantity: Mapped[int] = mapped_column(Integer)  # signed
    balance_after: Mapped[int] = mapped_column(Integer)  # this product in this bin
    reason: Mapped[str] = mapped_column(String(200), default="")
    reference: Mapped[str] = mapped_column(String(80), default="")  # PO, pick list, count
    created_by_name: Mapped[str] = mapped_column(String(120), default="")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow, index=True)


class PickStatus(StrEnum):
    OPEN = "open"  # stock reserved, nobody picked yet
    PICKING = "picking"  # someone started scanning
    PICKED = "picked"  # everything collected: stock has left the bins
    PACKED = "packed"  # boxed, and the order's shipment made
    CANCELLED = "cancelled"


class PickList(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "pick_lists"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    number: Mapped[str] = mapped_column(String(20), index=True)  # "PL-1042"
    warehouse_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("warehouses.id"), index=True)
    customer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("customers.id"), index=True)
    order_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("channel_orders.id", ondelete="CASCADE"), index=True
    )
    status: Mapped[PickStatus] = mapped_column(String(20), default=PickStatus.OPEN, index=True)
    picked_by_name: Mapped[str] = mapped_column(String(120), default="")
    picked_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    packed_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    shipment_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("shipments.id", ondelete="SET NULL"), nullable=True
    )


class PickLine(TenantMixin, TenantBase):
    __tablename__ = "pick_lines"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    pick_list_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("pick_lists.id", ondelete="CASCADE"), index=True
    )
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("products.id"), index=True)
    bin_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("bins.id"))
    quantity: Mapped[int] = mapped_column(Integer)
    picked: Mapped[int] = mapped_column(Integer, default=0)


class CountStatus(StrEnum):
    OPEN = "open"
    COMPLETED = "completed"
    CANCELLED = "cancelled"


class CycleCount(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "cycle_counts"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    number: Mapped[str] = mapped_column(String(20), index=True)  # "CC-0007"
    warehouse_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("warehouses.id"), index=True)
    status: Mapped[CountStatus] = mapped_column(String(20), default=CountStatus.OPEN, index=True)
    # The bins being counted, including empty ones (they may turn out not to be).
    bin_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    completed_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    completed_by_name: Mapped[str] = mapped_column(String(120), default="")


class CountLine(TenantMixin, TenantBase):
    """What the system expected in a bin when the count started, and what was counted."""

    __tablename__ = "count_lines"
    __table_args__ = (UniqueConstraint("count_id", "bin_id", "product_id", name="uq_count_line"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    count_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("cycle_counts.id", ondelete="CASCADE"), index=True
    )
    bin_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("bins.id"), index=True)
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("products.id"))
    expected: Mapped[int] = mapped_column(Integer)
    counted: Mapped[int | None] = mapped_column(Integer, nullable=True)
    reason: Mapped[str] = mapped_column(String(200), default="")


class ChannelStock(TenantMixin, TenantBase):
    """What a store was last told about one product (stock sync), so unchanged numbers
    aren't sent again and failures show per product."""

    __tablename__ = "channel_stock"
    __table_args__ = (UniqueConstraint("channel_id", "product_id", name="uq_channel_stock"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    channel_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("shopify_stores.id", ondelete="CASCADE"), index=True
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("products.id", ondelete="CASCADE"), index=True
    )
    quantity: Mapped[int | None] = mapped_column(Integer, nullable=True)  # last sent
    pushed_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    error: Mapped[str] = mapped_column(String(300), default="")


class ProductImport(TenantMixin, TenantBase):
    """One product import, kept so it can be undone: the products it created, the fields it
    changed ({product id: {field: [old, new]}}, values as text) and the stock movements it made.
    Undo reverses the movements (as adjustments), puts the old values back and retires the
    products it created."""

    __tablename__ = "product_imports"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    filename: Mapped[str] = mapped_column(String(200), default="")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow, index=True)
    created_by_name: Mapped[str] = mapped_column(String(120), default="")
    created: Mapped[int] = mapped_column(Integer, default=0)
    updated: Mapped[int] = mapped_column(Integer, default=0)
    units: Mapped[int] = mapped_column(Integer, default=0)  # opening stock received
    stock_set: Mapped[int] = mapped_column(Integer, default=0)  # bins set from the file
    created_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    changes: Mapped[dict[str, dict[str, list]]] = mapped_column(JSON, default=dict)
    movement_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    undone_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    undone_by_name: Mapped[str] = mapped_column(String(120), default="")
