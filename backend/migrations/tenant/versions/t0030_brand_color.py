"""branding: a brand color for the customer portal and tracking page

Revision ID: t0030
Revises: t0029
Create Date: 2026-12-03 13:18:03.623160
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "t0030"
down_revision: str | None = "t0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "company_profiles",
        sa.Column("brand_color", sa.String(length=7), server_default="", nullable=False),
    )


def downgrade() -> None:
    with op.batch_alter_table("company_profiles") as batch:
        batch.drop_column("brand_color")
