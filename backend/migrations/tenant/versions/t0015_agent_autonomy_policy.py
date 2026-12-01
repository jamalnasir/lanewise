"""agent autonomy: pause switch, levels policy, approvers, dismiss reasons

Revision ID: t0015
Revises: t0014
Create Date: 2026-12-02 09:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "t0015"
down_revision: str | None = "t0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _settings_columns() -> list[sa.Column]:
    return [
        sa.Column("paused", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("paused_by", sa.String(120), nullable=False, server_default=""),
        sa.Column("paused_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("default_level", sa.String(16), nullable=False, server_default="approve_first"),
        sa.Column("capability_max", sa.JSON(), nullable=False, server_default=sa.text("'{}'")),
        sa.Column("approvers", sa.JSON(), nullable=False, server_default=sa.text("'{}'")),
        sa.Column(
            "require_dismiss_reason", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
        sa.Column(
            "explain_recommendations", sa.Boolean(), nullable=False, server_default=sa.true()
        ),
    ]


def _suggestion_columns() -> list[sa.Column]:
    return [
        sa.Column("level", sa.String(16), nullable=False, server_default=""),
        sa.Column("automatic", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("dismiss_reason", sa.String(500), nullable=False, server_default=""),
    ]


def upgrade() -> None:
    for column in _settings_columns():
        op.add_column("ai_settings", column)
    for column in _suggestion_columns():
        op.add_column("agent_suggestions", column)


def downgrade() -> None:
    with op.batch_alter_table("agent_suggestions") as batch:
        for column in reversed(_suggestion_columns()):
            batch.drop_column(column.name)
    with op.batch_alter_table("ai_settings") as batch:
        for column in reversed(_settings_columns()):
            batch.drop_column(column.name)
