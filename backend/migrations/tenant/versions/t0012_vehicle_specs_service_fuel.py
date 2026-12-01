"""vehicle specs, service records and fuel log

Revision ID: t0012
Revises: t0011
Create Date: 2026-12-01 21:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "t0012"
down_revision: str | None = "t0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

def _columns() -> list[sa.Column]:
    return [
        sa.Column("engine", sa.String(80), nullable=False, server_default=""),
        sa.Column("fuel_type", sa.String(20), nullable=False, server_default="diesel"),
        sa.Column("plate_state", sa.String(2), nullable=False, server_default=""),
        sa.Column("registration_expires_on", sa.Date(), nullable=True),
        sa.Column("gvwr_lb", sa.Integer(), nullable=True),
        sa.Column("axles", sa.Integer(), nullable=True),
        sa.Column("ownership", sa.String(10), nullable=False, server_default="owned"),
        sa.Column("in_service_on", sa.Date(), nullable=True),
        sa.Column("trailer", sa.String(40), nullable=False, server_default=""),
        sa.Column("eld_device", sa.String(60), nullable=False, server_default=""),
        sa.Column("pm_interval_mi", sa.Integer(), nullable=True),
        sa.Column("inspection_due_on", sa.Date(), nullable=True),
        sa.Column("insurance_policy", sa.String(60), nullable=False, server_default=""),
        sa.Column("insurance_expires_on", sa.Date(), nullable=True),
        sa.Column("toll_tag", sa.String(40), nullable=False, server_default=""),
    ]


def upgrade() -> None:
    for column in _columns():
        op.add_column("vehicles", column)
    op.create_table(
        "vehicle_service_records",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("vehicle_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("scheduled_for", sa.DateTime(timezone=True), nullable=False),
        sa.Column("completed_on", sa.Date(), nullable=True),
        sa.Column("odometer_mi", sa.Integer(), nullable=True),
        sa.Column("cost", sa.Numeric(10, 2), nullable=True),
        sa.Column("shop", sa.String(120), nullable=False),
        sa.Column("extra_items", sa.JSON(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=False),
        sa.Column("marked_in_shop", sa.Boolean(), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["vehicle_id"], ["vehicles.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_vehicle_service_records_tenant_id"), "vehicle_service_records", ["tenant_id"]
    )
    op.create_index(
        op.f("ix_vehicle_service_records_vehicle_id"), "vehicle_service_records", ["vehicle_id"]
    )
    op.create_table(
        "vehicle_fuel_logs",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("vehicle_id", sa.Uuid(), nullable=False),
        sa.Column("filled_on", sa.Date(), nullable=False),
        sa.Column("gallons", sa.Numeric(8, 2), nullable=False),
        sa.Column("cost", sa.Numeric(10, 2), nullable=True),
        sa.Column("odometer_mi", sa.Integer(), nullable=True),
        sa.Column("location", sa.String(120), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["vehicle_id"], ["vehicles.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_vehicle_fuel_logs_tenant_id"), "vehicle_fuel_logs", ["tenant_id"])
    op.create_index(op.f("ix_vehicle_fuel_logs_vehicle_id"), "vehicle_fuel_logs", ["vehicle_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_vehicle_fuel_logs_vehicle_id"), table_name="vehicle_fuel_logs")
    op.drop_index(op.f("ix_vehicle_fuel_logs_tenant_id"), table_name="vehicle_fuel_logs")
    op.drop_table("vehicle_fuel_logs")
    op.drop_index(
        op.f("ix_vehicle_service_records_vehicle_id"), table_name="vehicle_service_records"
    )
    op.drop_index(
        op.f("ix_vehicle_service_records_tenant_id"), table_name="vehicle_service_records"
    )
    op.drop_table("vehicle_service_records")
    with op.batch_alter_table("vehicles") as batch:
        for column in reversed(_columns()):
            batch.drop_column(column.name)
