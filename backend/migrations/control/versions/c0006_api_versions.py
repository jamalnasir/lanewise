"""api keys: pinned API version; request log records version and deprecated calls

Revision ID: c0006
Revises: c0005
Create Date: 2026-12-03 14:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c0006"
down_revision: str | None = "c0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Keys made before versions existed are pinned to the first version.
    op.add_column(
        "api_keys",
        sa.Column("api_version", sa.String(length=10), nullable=False, server_default="2026-12-03"),
    )
    op.add_column(
        "api_requests",
        sa.Column("api_version", sa.String(length=10), nullable=False, server_default=""),
    )
    op.add_column(
        "api_requests",
        sa.Column("deprecated", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column("api_requests", "deprecated")
    op.drop_column("api_requests", "api_version")
    op.drop_column("api_keys", "api_version")
