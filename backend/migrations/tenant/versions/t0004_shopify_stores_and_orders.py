"""shopify stores and orders

Revision ID: t0004
Revises: t0003
Create Date: 2026-12-01 13:28:55.148859
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = "t0004"
down_revision: str | None = "t0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "shopify_stores",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("shop_domain", sa.String(length=120), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("credentials_enc", sa.String(length=2000), nullable=False),
        sa.Column("customer_id", sa.Uuid(), nullable=False),
        sa.Column("origin_name", sa.String(length=160), nullable=False),
        sa.Column("origin_line1", sa.String(length=160), nullable=False),
        sa.Column("origin_city", sa.String(length=120), nullable=False),
        sa.Column("origin_region", sa.String(length=40), nullable=False),
        sa.Column("origin_postal_code", sa.String(length=20), nullable=False),
        sa.Column("origin_country", sa.String(length=2), nullable=False),
        sa.Column("origin_phone", sa.String(length=30), nullable=False),
        sa.Column("notify_customer", sa.Boolean(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.String(length=500), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_shopify_stores_shop_domain"), "shopify_stores", ["shop_domain"], unique=False
    )
    op.create_index(
        op.f("ix_shopify_stores_tenant_id"), "shopify_stores", ["tenant_id"], unique=False
    )
    op.create_table(
        "channel_orders",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("external_id", sa.String(length=80), nullable=False),
        sa.Column("number", sa.String(length=40), nullable=False),
        sa.Column("placed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("ship_name", sa.String(length=160), nullable=False),
        sa.Column("ship_company", sa.String(length=160), nullable=False),
        sa.Column("ship_line1", sa.String(length=160), nullable=False),
        sa.Column("ship_line2", sa.String(length=160), nullable=False),
        sa.Column("ship_city", sa.String(length=120), nullable=False),
        sa.Column("ship_region", sa.String(length=40), nullable=False),
        sa.Column("ship_postal_code", sa.String(length=20), nullable=False),
        sa.Column("ship_country", sa.String(length=2), nullable=False),
        sa.Column("ship_phone", sa.String(length=30), nullable=False),
        sa.Column("total_amount", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("weight_lb", sa.Numeric(precision=10, scale=3), nullable=False),
        sa.Column("items", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("shipment_id", sa.Uuid(), nullable=True),
        sa.Column("fulfillment_id", sa.String(length=80), nullable=False),
        sa.Column("fulfillment_status", sa.String(length=20), nullable=False),
        sa.Column("fulfillment_error", sa.String(length=500), nullable=False),
        sa.Column("fulfilled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["shipment_id"], ["shipments.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["store_id"], ["shopify_stores.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("store_id", "external_id", name="uq_order_store_external"),
    )
    op.create_index(op.f("ix_channel_orders_number"), "channel_orders", ["number"], unique=False)
    op.create_index(
        op.f("ix_channel_orders_shipment_id"), "channel_orders", ["shipment_id"], unique=False
    )
    op.create_index(op.f("ix_channel_orders_status"), "channel_orders", ["status"], unique=False)
    op.create_index(
        op.f("ix_channel_orders_store_id"), "channel_orders", ["store_id"], unique=False
    )
    op.create_index(
        op.f("ix_channel_orders_tenant_id"), "channel_orders", ["tenant_id"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_channel_orders_tenant_id"), table_name="channel_orders")
    op.drop_index(op.f("ix_channel_orders_store_id"), table_name="channel_orders")
    op.drop_index(op.f("ix_channel_orders_status"), table_name="channel_orders")
    op.drop_index(op.f("ix_channel_orders_shipment_id"), table_name="channel_orders")
    op.drop_index(op.f("ix_channel_orders_number"), table_name="channel_orders")
    op.drop_table("channel_orders")
    op.drop_index(op.f("ix_shopify_stores_tenant_id"), table_name="shopify_stores")
    op.drop_index(op.f("ix_shopify_stores_shop_domain"), table_name="shopify_stores")
    op.drop_table("shopify_stores")
