"""sales channels: WooCommerce and Magento stores next to Shopify (a platform per store)

Revision ID: t0026
Revises: t0025
Create Date: 2026-12-03 16:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "t0026"
down_revision: str | None = "t0025"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Every store connected so far is a Shopify store.
    op.add_column(
        "shopify_stores",
        sa.Column("platform", sa.String(length=20), nullable=False, server_default="shopify"),
    )


def downgrade() -> None:
    with op.batch_alter_table("shopify_stores") as batch:
        batch.drop_column("platform")
