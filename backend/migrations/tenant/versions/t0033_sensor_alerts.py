"""sensor alerts: devices that stop reporting or run low on battery, and the company's limits

Revision ID: t0033
Revises: t0032
Create Date: 2026-12-03 18:10:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "t0033"
down_revision: str | None = "t0032"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("iot_devices") as batch:
        batch.add_column(sa.Column("assigned_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("offline_since", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("low_battery_since", sa.DateTime(timezone=True), nullable=True))
    with op.batch_alter_table("company_profiles") as batch:
        batch.add_column(
            sa.Column("sensor_offline_minutes", sa.Integer(), nullable=False, server_default="60")
        )
        batch.add_column(
            sa.Column("sensor_low_battery_pct", sa.Integer(), nullable=False, server_default="20")
        )


def downgrade() -> None:
    with op.batch_alter_table("company_profiles") as batch:
        batch.drop_column("sensor_low_battery_pct")
        batch.drop_column("sensor_offline_minutes")
    with op.batch_alter_table("iot_devices") as batch:
        batch.drop_column("low_battery_since")
        batch.drop_column("offline_since")
        batch.drop_column("assigned_at")
