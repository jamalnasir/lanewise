"""return requests

Revision ID: t0005
Revises: t0004
Create Date: 2026-12-01 13:42:52.513600
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = "t0005"
down_revision: str | None = "t0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "return_requests",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("number", sa.String(length=20), nullable=False),
        sa.Column("shipment_id", sa.Uuid(), nullable=False),
        sa.Column("return_shipment_id", sa.Uuid(), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("reason", sa.String(length=30), nullable=False),
        sa.Column("notes", sa.Text(), nullable=False),
        sa.Column("items", sa.JSON(), nullable=False),
        sa.Column("requested_by", sa.String(length=20), nullable=False),
        sa.Column("contact_email", sa.String(length=254), nullable=False),
        sa.Column("decision_note", sa.String(length=500), nullable=False),
        sa.Column("label_emailed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["return_shipment_id"], ["shipments.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["shipment_id"], ["shipments.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("tenant_id", "number", name="uq_return_tenant_number"),
    )
    op.create_index(op.f("ix_return_requests_number"), "return_requests", ["number"], unique=False)
    op.create_index(
        op.f("ix_return_requests_return_shipment_id"),
        "return_requests",
        ["return_shipment_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_return_requests_shipment_id"), "return_requests", ["shipment_id"], unique=False
    )
    op.create_index(op.f("ix_return_requests_status"), "return_requests", ["status"], unique=False)
    op.create_index(
        op.f("ix_return_requests_tenant_id"), "return_requests", ["tenant_id"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_return_requests_tenant_id"), table_name="return_requests")
    op.drop_index(op.f("ix_return_requests_status"), table_name="return_requests")
    op.drop_index(op.f("ix_return_requests_shipment_id"), table_name="return_requests")
    op.drop_index(op.f("ix_return_requests_return_shipment_id"), table_name="return_requests")
    op.drop_index(op.f("ix_return_requests_number"), table_name="return_requests")
    op.drop_table("return_requests")
