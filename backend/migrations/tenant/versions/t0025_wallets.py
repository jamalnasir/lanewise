"""wallets: prepaid Lanewise credit and its ledger (label fees, refunds, card top-ups)

Revision ID: t0025
Revises: t0024
Create Date: 2026-12-02 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "t0025"
down_revision: str | None = "t0024"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "wallets",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("balance", sa.Numeric(12, 2), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("low_balance_alert", sa.Numeric(12, 2), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_wallets_tenant_id"), "wallets", ["tenant_id"], unique=True)
    op.create_table(
        "wallet_entries",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(length=20), nullable=False),
        sa.Column("amount", sa.Numeric(12, 2), nullable=False),
        sa.Column("balance_after", sa.Numeric(12, 2), nullable=False),
        sa.Column("description", sa.String(length=300), nullable=False),
        sa.Column("shipment_id", sa.Uuid(), nullable=True),
        sa.Column("reference", sa.String(length=200), nullable=True),
        sa.Column("receipt_url", sa.String(length=500), nullable=False),
        sa.Column("created_by_name", sa.String(length=120), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("reference"),
    )
    op.create_index(op.f("ix_wallet_entries_tenant_id"), "wallet_entries", ["tenant_id"])
    op.create_index(op.f("ix_wallet_entries_shipment_id"), "wallet_entries", ["shipment_id"])
    op.create_index("ix_wallet_entries_created_at", "wallet_entries", ["tenant_id", "created_at"])


def downgrade() -> None:
    op.drop_table("wallet_entries")
    op.drop_table("wallets")
