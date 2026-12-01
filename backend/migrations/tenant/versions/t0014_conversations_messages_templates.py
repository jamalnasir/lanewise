"""conversations, messages and message templates (communication)

Revision ID: t0014
Revises: t0013
Create Date: 2026-12-01 12:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = 't0014'
down_revision: str | None = 't0013'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _base() -> list[sa.Column]:
    return [
        sa.Column('tenant_id', sa.Uuid(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    ]


def upgrade() -> None:
    op.create_table(
        'conversations',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('kind', sa.String(length=12), nullable=False),
        sa.Column('customer_id', sa.Uuid(), nullable=True),
        sa.Column('contact_id', sa.Uuid(), nullable=True),
        sa.Column('driver_id', sa.Uuid(), nullable=True),
        sa.Column('shipment_id', sa.Uuid(), nullable=True),
        sa.Column('name', sa.String(length=160), nullable=False),
        sa.Column('subject', sa.String(length=200), nullable=False),
        sa.Column('channel', sa.String(length=8), nullable=False),
        sa.Column('status', sa.String(length=10), nullable=False),
        sa.Column('last_message_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('last_preview', sa.String(length=300), nullable=False),
        sa.Column('unread', sa.Boolean(), nullable=False),
        *_base(),
        sa.ForeignKeyConstraint(['customer_id'], ['customers.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['contact_id'], ['contacts.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['driver_id'], ['drivers.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['shipment_id'], ['shipments.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    for col in ('tenant_id', 'kind', 'customer_id', 'driver_id', 'status', 'last_message_at'):
        op.create_index(op.f(f'ix_conversations_{col}'), 'conversations', [col], unique=False)

    op.create_table(
        'messages',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('conversation_id', sa.Uuid(), nullable=False),
        sa.Column('direction', sa.String(length=6), nullable=False),
        sa.Column('channel', sa.String(length=8), nullable=False),
        sa.Column('author_name', sa.String(length=120), nullable=False),
        sa.Column('author_kind', sa.String(length=10), nullable=False),
        sa.Column('approved_by', sa.String(length=120), nullable=False),
        sa.Column('to_address', sa.String(length=254), nullable=False),
        sa.Column('subject', sa.String(length=200), nullable=False),
        sa.Column('body', sa.Text(), nullable=False),
        sa.Column('sent_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('status', sa.String(length=8), nullable=False),
        sa.Column('error', sa.String(length=300), nullable=False),
        *_base(),
        sa.ForeignKeyConstraint(['conversation_id'], ['conversations.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    for col in ('tenant_id', 'conversation_id'):
        op.create_index(op.f(f'ix_messages_{col}'), 'messages', [col], unique=False)

    op.create_table(
        'message_templates',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('name', sa.String(length=120), nullable=False),
        sa.Column('channel', sa.String(length=8), nullable=False),
        sa.Column('subject', sa.String(length=200), nullable=False),
        sa.Column('body', sa.Text(), nullable=False),
        sa.Column('auto_send', sa.Boolean(), nullable=False),
        sa.Column('use_count', sa.Integer(), nullable=False),
        *_base(),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(
        op.f('ix_message_templates_tenant_id'), 'message_templates', ['tenant_id'], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f('ix_message_templates_tenant_id'), table_name='message_templates')
    op.drop_table('message_templates')
    for col in ('tenant_id', 'conversation_id'):
        op.drop_index(op.f(f'ix_messages_{col}'), table_name='messages')
    op.drop_table('messages')
    for col in ('tenant_id', 'kind', 'customer_id', 'driver_id', 'status', 'last_message_at'):
        op.drop_index(op.f(f'ix_conversations_{col}'), table_name='conversations')
    op.drop_table('conversations')
