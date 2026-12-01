"""route plans

Revision ID: t0007
Revises: t0006
Create Date: 2026-12-01 16:12:27.707631
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = 't0007'
down_revision: str | None = 't0006'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table('route_plans',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('code', sa.String(length=20), nullable=False),
    sa.Column('name', sa.String(length=120), nullable=False),
    sa.Column('plan_date', sa.Date(), nullable=False),
    sa.Column('depart_time', sa.Time(), nullable=False),
    sa.Column('depot_name', sa.String(length=160), nullable=False),
    sa.Column('depot_lat', sa.Float(), nullable=False),
    sa.Column('depot_lng', sa.Float(), nullable=False),
    sa.Column('driver_id', sa.Uuid(), nullable=True),
    sa.Column('vehicle_id', sa.Uuid(), nullable=True),
    sa.Column('status', sa.String(length=20), nullable=False),
    sa.Column('suggested_order', sa.JSON(), nullable=True),
    sa.Column('suggested_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('tenant_id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['driver_id'], ['drivers.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['vehicle_id'], ['vehicles.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('tenant_id', 'code', name='uq_route_plan_tenant_code')
    )
    op.create_index(op.f('ix_route_plans_plan_date'), 'route_plans', ['plan_date'], unique=False)
    op.create_index(op.f('ix_route_plans_tenant_id'), 'route_plans', ['tenant_id'], unique=False)
    op.create_table('route_stops',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('plan_id', sa.Uuid(), nullable=False),
    sa.Column('position', sa.Integer(), nullable=False),
    sa.Column('name', sa.String(length=160), nullable=False),
    sa.Column('customer_id', sa.Uuid(), nullable=True),
    sa.Column('shipment_id', sa.Uuid(), nullable=True),
    sa.Column('address', sa.String(length=200), nullable=False),
    sa.Column('city', sa.String(length=120), nullable=False),
    sa.Column('lat', sa.Float(), nullable=False),
    sa.Column('lng', sa.Float(), nullable=False),
    sa.Column('window_start', sa.Time(), nullable=False),
    sa.Column('window_end', sa.Time(), nullable=False),
    sa.Column('service_minutes', sa.Integer(), nullable=False),
    sa.Column('notes', sa.Text(), nullable=False),
    sa.Column('tenant_id', sa.Uuid(), nullable=False),
    sa.ForeignKeyConstraint(['customer_id'], ['customers.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['plan_id'], ['route_plans.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['shipment_id'], ['shipments.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_route_stops_plan_id'), 'route_stops', ['plan_id'], unique=False)
    op.create_index(op.f('ix_route_stops_tenant_id'), 'route_stops', ['tenant_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_route_stops_tenant_id'), table_name='route_stops')
    op.drop_index(op.f('ix_route_stops_plan_id'), table_name='route_stops')
    op.drop_table('route_stops')
    op.drop_index(op.f('ix_route_plans_tenant_id'), table_name='route_plans')
    op.drop_index(op.f('ix_route_plans_plan_date'), table_name='route_plans')
    op.drop_table('route_plans')
