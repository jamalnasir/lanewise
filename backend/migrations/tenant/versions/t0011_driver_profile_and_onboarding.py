"""driver profile and onboarding checks

Revision ID: t0011
Revises: t0010
Create Date: 2026-12-01 20:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "t0011"
down_revision: str | None = "t0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

COLUMNS = [
    sa.Column("date_of_birth", sa.Date(), nullable=True),
    sa.Column("preferred_contact", sa.String(10), nullable=False, server_default="sms"),
    sa.Column("languages", sa.String(120), nullable=False, server_default=""),
    sa.Column("cdl_number", sa.String(30), nullable=False, server_default=""),
    sa.Column("cdl_state", sa.String(2), nullable=False, server_default=""),
    sa.Column("endorsements", sa.JSON(), nullable=False, server_default="[]"),
    sa.Column("restrictions", sa.String(120), nullable=False, server_default=""),
    sa.Column("years_driving", sa.Integer(), nullable=True),
    sa.Column("driver_type", sa.String(20), nullable=False, server_default="company"),
    sa.Column("pay_rate", sa.String(60), nullable=False, server_default=""),
    sa.Column("hos_rule", sa.String(10), nullable=False, server_default="us_70_8"),
    sa.Column("fuel_card", sa.String(40), nullable=False, server_default=""),
    sa.Column("team", sa.String(10), nullable=False, server_default="solo"),
    # Drivers already on the roster count as onboarded.
    sa.Column("onboarding", sa.Boolean(), nullable=False, server_default=sa.false()),
    sa.Column("checks", sa.JSON(), nullable=False, server_default="{}"),
]


def upgrade() -> None:
    with op.batch_alter_table("drivers") as batch:
        for c in COLUMNS:
            batch.add_column(c)


def downgrade() -> None:
    with op.batch_alter_table("drivers") as batch:
        for c in reversed(COLUMNS):
            batch.drop_column(c.name)
