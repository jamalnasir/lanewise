"""customs declarations

Revision ID: t0003
Revises: t0002
Create Date: 2026-12-01 16:20:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = 't0003'
down_revision: str | None = 't0002'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table('customs_declarations',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('shipment_id', sa.Uuid(), nullable=False),
    sa.Column('contents_type', sa.String(length=20), nullable=False),
    sa.Column('incoterm', sa.String(length=3), nullable=False),
    sa.Column('currency', sa.String(length=3), nullable=False),
    sa.Column('invoice_number', sa.String(length=35), nullable=False),
    sa.Column('invoice_date', sa.Date(), nullable=False),
    sa.Column('exporter_tax_id', sa.String(length=40), nullable=False),
    sa.Column('importer_tax_id', sa.String(length=40), nullable=False),
    sa.Column('tenant_id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['shipment_id'], ['shipments.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_customs_declarations_shipment_id'), 'customs_declarations', ['shipment_id'], unique=True)
    op.create_index(op.f('ix_customs_declarations_tenant_id'), 'customs_declarations', ['tenant_id'], unique=False)
    op.create_table('customs_items',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('declaration_id', sa.Uuid(), nullable=False),
    sa.Column('position', sa.Integer(), nullable=False),
    sa.Column('description', sa.String(length=105), nullable=False),
    sa.Column('quantity', sa.Integer(), nullable=False),
    sa.Column('unit_value', sa.Numeric(precision=12, scale=2), nullable=False),
    sa.Column('weight_lb', sa.Numeric(precision=10, scale=3), nullable=False),
    sa.Column('origin_country', sa.String(length=2), nullable=False),
    sa.Column('hs_code', sa.String(length=12), nullable=False),
    sa.Column('sku', sa.String(length=35), nullable=False),
    sa.Column('tenant_id', sa.Uuid(), nullable=False),
    sa.ForeignKeyConstraint(['declaration_id'], ['customs_declarations.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_customs_items_declaration_id'), 'customs_items', ['declaration_id'], unique=False)
    op.create_index(op.f('ix_customs_items_tenant_id'), 'customs_items', ['tenant_id'], unique=False)
    op.add_column('shipments', sa.Column('customs_invoice_key', sa.String(length=300), server_default='', nullable=False))


def downgrade() -> None:
    with op.batch_alter_table('shipments') as batch:
        batch.drop_column('customs_invoice_key')
    op.drop_index(op.f('ix_customs_items_tenant_id'), table_name='customs_items')
    op.drop_index(op.f('ix_customs_items_declaration_id'), table_name='customs_items')
    op.drop_table('customs_items')
    op.drop_index(op.f('ix_customs_declarations_tenant_id'), table_name='customs_declarations')
    op.drop_index(op.f('ix_customs_declarations_shipment_id'), table_name='customs_declarations')
    op.drop_table('customs_declarations')
