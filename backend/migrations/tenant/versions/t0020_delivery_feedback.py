"""delivery feedback: ratings and NPS from the public tracking page

Revision ID: t0020
Revises: t0019
Create Date: 2026-12-03 09:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "t0020"
down_revision: str | None = "t0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "delivery_feedback",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("shipment_id", sa.Uuid(), nullable=False),
        sa.Column("customer_id", sa.Uuid(), nullable=False),
        sa.Column("driver_id", sa.Uuid(), nullable=True),
        sa.Column("rating", sa.Integer(), nullable=False),
        sa.Column("nps", sa.Integer(), nullable=True),
        sa.Column("comment", sa.String(length=1000), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["shipment_id"], ["shipments.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("shipment_id"),
    )
    for col in ("tenant_id", "shipment_id", "customer_id", "driver_id"):
        op.create_index(
            op.f(f"ix_delivery_feedback_{col}"), "delivery_feedback", [col], unique=False
        )


def downgrade() -> None:
    for col in ("driver_id", "customer_id", "shipment_id", "tenant_id"):
        op.drop_index(op.f(f"ix_delivery_feedback_{col}"), table_name="delivery_feedback")
    op.drop_table("delivery_feedback")
