"""customer profile, contact roles, customer locations and contracts

Revision ID: t0013
Revises: t0012
Create Date: 2026-12-01 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "t0013"
down_revision: str | None = "t0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("customers") as b:
        b.add_column(sa.Column("account_owner_id", sa.Uuid(), nullable=True))
        b.add_column(
            sa.Column("legal_name", sa.String(length=200), nullable=False, server_default="")
        )
        b.add_column(sa.Column("website", sa.String(length=200), nullable=False, server_default=""))
        b.add_column(sa.Column("industry", sa.String(length=60), nullable=False, server_default=""))
        b.add_column(
            sa.Column("headquarters", sa.String(length=300), nullable=False, server_default="")
        )
        b.add_column(sa.Column("credit_limit", sa.Numeric(12, 2), nullable=True))
        b.add_column(sa.Column("notes", sa.Text(), nullable=False, server_default=""))
        b.add_column(
            sa.Column("weekly_report", sa.Boolean(), nullable=False, server_default=sa.false())
        )
        b.add_column(sa.Column("weekly_report_sent_on", sa.Date(), nullable=True))
    with op.batch_alter_table("contacts") as b:
        b.add_column(
            sa.Column("role", sa.String(length=20), nullable=False, server_default="other")
        )
    op.execute("UPDATE contacts SET role = 'primary' WHERE is_primary")

    op.create_table(
        "customer_locations",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("customer_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("line1", sa.String(length=200), nullable=False),
        sa.Column("city", sa.String(length=120), nullable=False),
        sa.Column("region", sa.String(length=60), nullable=False),
        sa.Column("postal_code", sa.String(length=20), nullable=False),
        sa.Column("country", sa.String(length=2), nullable=False),
        sa.Column("receiving_hours", sa.String(length=120), nullable=False),
        sa.Column("dock_notes", sa.Text(), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["customer_id"], ["customers.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_customer_locations_customer_id"), "customer_locations", ["customer_id"]
    )
    op.create_index(op.f("ix_customer_locations_tenant_id"), "customer_locations", ["tenant_id"])

    op.create_table(
        "customer_contracts",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("customer_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("starts_on", sa.Date(), nullable=True),
        sa.Column("renews_on", sa.Date(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=False),
        sa.Column("document_id", sa.Uuid(), nullable=True),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["customer_id"], ["customers.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["document_id"], ["documents.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_customer_contracts_customer_id"), "customer_contracts", ["customer_id"]
    )
    op.create_index(op.f("ix_customer_contracts_tenant_id"), "customer_contracts", ["tenant_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_customer_contracts_tenant_id"), table_name="customer_contracts")
    op.drop_index(op.f("ix_customer_contracts_customer_id"), table_name="customer_contracts")
    op.drop_table("customer_contracts")
    op.drop_index(op.f("ix_customer_locations_tenant_id"), table_name="customer_locations")
    op.drop_index(op.f("ix_customer_locations_customer_id"), table_name="customer_locations")
    op.drop_table("customer_locations")
    with op.batch_alter_table("contacts") as b:
        b.drop_column("role")
    with op.batch_alter_table("customers") as b:
        for col in (
            "weekly_report_sent_on",
            "weekly_report",
            "notes",
            "credit_limit",
            "headquarters",
            "industry",
            "website",
            "legal_name",
            "account_owner_id",
        ):
            b.drop_column(col)
