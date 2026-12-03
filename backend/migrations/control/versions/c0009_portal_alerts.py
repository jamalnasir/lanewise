"""portal alerts: which email alerts each portal user wants, and low-stock SKUs already sent

Revision ID: c0009
Revises: c0008
Create Date: 2026-12-03 14:20:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c0009"
down_revision: str | None = "c0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "portal_users",
        sa.Column("alerts", sa.JSON(), nullable=False, server_default=sa.text("'{}'")),
    )
    op.add_column(
        "portal_users",
        sa.Column("low_stock_sent", sa.JSON(), nullable=False, server_default=sa.text("'[]'")),
    )


def downgrade() -> None:
    with op.batch_alter_table("portal_users") as batch:
        batch.drop_column("low_stock_sent")
        batch.drop_column("alerts")
