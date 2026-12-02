"""telematics: provider connections, latest vehicle positions and driver HOS clocks

Revision ID: t0022
Revises: t0021
Create Date: 2026-12-03 15:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "t0022"
down_revision: str | None = "t0021"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _common() -> list[sa.Column]:
    return [
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    ]


def upgrade() -> None:
    op.create_table(
        "telematics_connections",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("credentials_enc", sa.String(length=2000), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.String(length=500), nullable=False),
        sa.Column("vehicles_seen", sa.Integer(), nullable=False),
        sa.Column("vehicles_matched", sa.Integer(), nullable=False),
        sa.Column("drivers_seen", sa.Integer(), nullable=False),
        sa.Column("drivers_matched", sa.Integer(), nullable=False),
        *_common(),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("tenant_id", "provider"),
    )
    op.create_index(
        op.f("ix_telematics_connections_tenant_id"), "telematics_connections", ["tenant_id"]
    )
    op.create_table(
        "vehicle_positions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("vehicle_id", sa.Uuid(), nullable=False),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("external_id", sa.String(length=60), nullable=False),
        sa.Column("lat", sa.Float(), nullable=False),
        sa.Column("lon", sa.Float(), nullable=False),
        sa.Column("speed_mph", sa.Float(), nullable=True),
        sa.Column("heading", sa.Float(), nullable=True),
        sa.Column("location", sa.String(length=200), nullable=False),
        sa.Column("fuel_pct", sa.Integer(), nullable=True),
        sa.Column("recorded_at", sa.DateTime(timezone=True), nullable=False),
        *_common(),
        sa.ForeignKeyConstraint(["vehicle_id"], ["vehicles.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_vehicle_positions_tenant_id"), "vehicle_positions", ["tenant_id"])
    op.create_index(
        op.f("ix_vehicle_positions_vehicle_id"), "vehicle_positions", ["vehicle_id"], unique=True
    )
    op.create_table(
        "driver_hos",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("driver_id", sa.Uuid(), nullable=False),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("external_id", sa.String(length=60), nullable=False),
        sa.Column("duty_status", sa.String(length=20), nullable=False),
        sa.Column("drive_left_s", sa.Integer(), nullable=True),
        sa.Column("shift_left_s", sa.Integer(), nullable=True),
        sa.Column("cycle_left_s", sa.Integer(), nullable=True),
        sa.Column("recorded_at", sa.DateTime(timezone=True), nullable=False),
        *_common(),
        sa.ForeignKeyConstraint(["driver_id"], ["drivers.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_driver_hos_tenant_id"), "driver_hos", ["tenant_id"])
    op.create_index(op.f("ix_driver_hos_driver_id"), "driver_hos", ["driver_id"], unique=True)


def downgrade() -> None:
    op.drop_table("driver_hos")
    op.drop_table("vehicle_positions")
    op.drop_table("telematics_connections")
