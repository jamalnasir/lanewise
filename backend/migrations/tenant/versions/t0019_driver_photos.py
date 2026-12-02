"""driver photos: an uploaded headshot per driver

Revision ID: t0019
Revises: t0018
Create Date: 2026-12-02 22:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "t0019"
down_revision: str | None = "t0018"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "drivers", sa.Column("photo_key", sa.String(300), nullable=False, server_default="")
    )
    op.add_column(
        "drivers", sa.Column("photo_type", sa.String(60), nullable=False, server_default="")
    )


def downgrade() -> None:
    with op.batch_alter_table("drivers") as batch:
        batch.drop_column("photo_type")
        batch.drop_column("photo_key")
