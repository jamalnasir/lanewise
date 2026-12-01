"""drivers and vehicles

Revision ID: t0006
Revises: t0005
Create Date: 2026-12-01 16:07:50.908609
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from app.modules.fleet.backfill import backfill_fleet


revision: str = 't0006'
down_revision: str | None = 't0005'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table('vehicles',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('code', sa.String(length=20), nullable=False),
    sa.Column('kind', sa.String(length=60), nullable=False),
    sa.Column('make', sa.String(length=60), nullable=False),
    sa.Column('model', sa.String(length=60), nullable=False),
    sa.Column('year', sa.Integer(), nullable=True),
    sa.Column('plate', sa.String(length=20), nullable=False),
    sa.Column('vin', sa.String(length=17), nullable=False),
    sa.Column('capacity_pallets', sa.Integer(), nullable=True),
    sa.Column('status', sa.String(length=20), nullable=False),
    sa.Column('odometer_mi', sa.Integer(), nullable=False),
    sa.Column('fuel_pct', sa.Integer(), nullable=True),
    sa.Column('next_service_on', sa.Date(), nullable=True),
    sa.Column('next_service_mi', sa.Integer(), nullable=True),
    sa.Column('home_base', sa.String(length=120), nullable=False),
    sa.Column('notes', sa.Text(), nullable=False),
    sa.Column('is_active', sa.Boolean(), nullable=False),
    sa.Column('tenant_id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('tenant_id', 'code', name='uq_vehicle_tenant_code')
    )
    op.create_index(op.f('ix_vehicles_tenant_id'), 'vehicles', ['tenant_id'], unique=False)
    op.create_table('drivers',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('code', sa.String(length=20), nullable=False),
    sa.Column('name', sa.String(length=120), nullable=False),
    sa.Column('phone', sa.String(length=30), nullable=False),
    sa.Column('email', sa.String(length=254), nullable=False),
    sa.Column('home_base', sa.String(length=120), nullable=False),
    sa.Column('license_class', sa.String(length=20), nullable=False),
    sa.Column('license_expires_on', sa.Date(), nullable=True),
    sa.Column('medical_expires_on', sa.Date(), nullable=True),
    sa.Column('hired_on', sa.Date(), nullable=True),
    sa.Column('duty_status', sa.String(length=20), nullable=False),
    sa.Column('vehicle_id', sa.Uuid(), nullable=True),
    sa.Column('notes', sa.Text(), nullable=False),
    sa.Column('is_active', sa.Boolean(), nullable=False),
    sa.Column('tenant_id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['vehicle_id'], ['vehicles.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('tenant_id', 'code', name='uq_driver_tenant_code')
    )
    op.create_index(op.f('ix_drivers_name'), 'drivers', ['name'], unique=False)
    op.create_index(op.f('ix_drivers_tenant_id'), 'drivers', ['tenant_id'], unique=False)
    op.add_column('shipments', sa.Column('driver_id', sa.Uuid(), nullable=True))
    op.add_column('shipments', sa.Column('vehicle_id', sa.Uuid(), nullable=True))
    op.create_index(op.f('ix_shipments_driver_id'), 'shipments', ['driver_id'], unique=False)
    op.create_index(op.f('ix_shipments_vehicle_id'), 'shipments', ['vehicle_id'], unique=False)
    # Named so downgrade can drop them. Batch mode: SQLite can't ALTER TABLE ADD CONSTRAINT.
    with op.batch_alter_table('shipments') as batch:
        batch.create_foreign_key(
            'fk_shipments_driver', 'drivers', ['driver_id'], ['id'], ondelete='SET NULL'
        )
        batch.create_foreign_key(
            'fk_shipments_vehicle', 'vehicles', ['vehicle_id'], ['id'], ondelete='SET NULL'
        )
    # Drivers and vehicles for the names already on shipments.
    backfill_fleet(op.get_bind())


def downgrade() -> None:
    with op.batch_alter_table('shipments') as batch:
        batch.drop_constraint('fk_shipments_vehicle', type_='foreignkey')
        batch.drop_constraint('fk_shipments_driver', type_='foreignkey')
    op.drop_index(op.f('ix_shipments_vehicle_id'), table_name='shipments')
    op.drop_index(op.f('ix_shipments_driver_id'), table_name='shipments')
    op.drop_column('shipments', 'vehicle_id')
    op.drop_column('shipments', 'driver_id')
    op.drop_index(op.f('ix_drivers_tenant_id'), table_name='drivers')
    op.drop_index(op.f('ix_drivers_name'), table_name='drivers')
    op.drop_table('drivers')
    op.drop_index(op.f('ix_vehicles_tenant_id'), table_name='vehicles')
    op.drop_table('vehicles')
