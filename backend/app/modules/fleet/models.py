"""Drivers and vehicles (company database).

Shipments point at their driver and vehicle (driver_id, vehicle_id) and keep display copies
(driver_name, vehicle_label) so lists don't need joins.
"""

import uuid
from datetime import date
from enum import StrEnum

from sqlalchemy import Date, ForeignKey, Integer, String, Text, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin


class DutyStatus(StrEnum):
    ON_DUTY = "on_duty"
    ON_BREAK = "on_break"
    OFF_DUTY = "off_duty"


class VehicleStatus(StrEnum):
    IN_SERVICE = "in_service"
    IN_SHOP = "in_shop"
    OUT_OF_SERVICE = "out_of_service"


class Vehicle(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "vehicles"
    __table_args__ = (UniqueConstraint("tenant_id", "code", name="uq_vehicle_tenant_code"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    code: Mapped[str] = mapped_column(String(20))  # V-184
    kind: Mapped[str] = mapped_column(String(60), default="")  # Day cab, Reefer 53', ...
    make: Mapped[str] = mapped_column(String(60), default="")
    model: Mapped[str] = mapped_column(String(60), default="")
    year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    plate: Mapped[str] = mapped_column(String(20), default="")
    vin: Mapped[str] = mapped_column(String(17), default="")
    capacity_pallets: Mapped[int | None] = mapped_column(Integer, nullable=True)
    status: Mapped[VehicleStatus] = mapped_column(String(20), default=VehicleStatus.IN_SERVICE)
    odometer_mi: Mapped[int] = mapped_column(Integer, default=0)
    fuel_pct: Mapped[int | None] = mapped_column(Integer, nullable=True)
    next_service_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    next_service_mi: Mapped[int | None] = mapped_column(Integer, nullable=True)
    home_base: Mapped[str] = mapped_column(String(120), default="")
    notes: Mapped[str] = mapped_column(Text, default="")
    is_active: Mapped[bool] = mapped_column(default=True)


class Driver(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "drivers"
    __table_args__ = (UniqueConstraint("tenant_id", "code", name="uq_driver_tenant_code"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    code: Mapped[str] = mapped_column(String(20))  # DRV-2001
    name: Mapped[str] = mapped_column(String(120), index=True)
    phone: Mapped[str] = mapped_column(String(30), default="")
    email: Mapped[str] = mapped_column(String(254), default="")
    home_base: Mapped[str] = mapped_column(String(120), default="")
    license_class: Mapped[str] = mapped_column(String(20), default="")  # CDL-A, CDL-B, ...
    license_expires_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    medical_expires_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    hired_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    duty_status: Mapped[DutyStatus] = mapped_column(String(20), default=DutyStatus.ON_DUTY)
    vehicle_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("vehicles.id", ondelete="SET NULL"), nullable=True
    )
    notes: Mapped[str] = mapped_column(Text, default="")
    is_active: Mapped[bool] = mapped_column(default=True)
