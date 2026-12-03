"""Sensors (IoT): devices that report temperature, humidity, position, shock or door state, the
readings they send, and temperature excursions on shipments that have a required range.

    DeviceKey   (control database) the hash of a device's ingest key -> its company and device.
                A device sends readings with `Authorization: Bearer lwd_...`; the key is shown
                once, like an API key, and can only post readings.
    Device      a sensor, optionally riding with one shipment at a time
    Reading     one timestamped report from a device (any of the measurements may be missing)
    Excursion   a stretch of readings outside the shipment's temperature range, open until a
                reading is back inside it

A device on a moving shipment that stops reporting is marked offline (offline_since) until its
next reading; a low battery is marked (low_battery_since) until it's charged again.
"""

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import Float, ForeignKey, Integer, Numeric, String, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import ControlBase, TenantBase, TenantMixin, TimestampMixin, UtcDateTime, utcnow


class DeviceKey(ControlBase):
    __tablename__ = "iot_device_keys"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), index=True
    )
    device_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)  # in the company database
    secret_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
    revoked_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)


class Device(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "iot_devices"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(120))
    serial: Mapped[str] = mapped_column(String(80), default="")
    model: Mapped[str] = mapped_column(String(80), default="")  # maker/model, for people
    key_prefix: Mapped[str] = mapped_column(String(16), default="")
    shipment_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("shipments.id", ondelete="SET NULL"), nullable=True, index=True
    )
    is_active: Mapped[bool] = mapped_column(default=True)
    last_seen_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    last_temperature_c: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
    last_battery_pct: Mapped[int | None] = mapped_column(Integer, nullable=True)
    assigned_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    offline_since: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    low_battery_since: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)


class Reading(TenantMixin, TenantBase):
    __tablename__ = "sensor_readings"
    __table_args__ = (UniqueConstraint("device_id", "recorded_at", name="uq_reading_device_time"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    device_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("iot_devices.id", ondelete="CASCADE"), index=True
    )
    shipment_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("shipments.id", ondelete="SET NULL"), nullable=True, index=True
    )
    recorded_at: Mapped[datetime] = mapped_column(UtcDateTime(), index=True)
    received_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
    temperature_c: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
    humidity_pct: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
    lat: Mapped[float | None] = mapped_column(Float, nullable=True)
    lon: Mapped[float | None] = mapped_column(Float, nullable=True)
    battery_pct: Mapped[int | None] = mapped_column(Integer, nullable=True)
    shock_g: Mapped[Decimal | None] = mapped_column(Numeric(6, 2), nullable=True)
    door_open: Mapped[bool | None] = mapped_column(nullable=True)


class Excursion(TenantMixin, TenantBase):
    __tablename__ = "temperature_excursions"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    shipment_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("shipments.id", ondelete="CASCADE"), index=True
    )
    device_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("iot_devices.id", ondelete="CASCADE"))
    direction: Mapped[str] = mapped_column(String(4))  # "high" | "low"
    limit_c: Mapped[Decimal] = mapped_column(Numeric(5, 2))  # the bound it crossed
    worst_c: Mapped[Decimal] = mapped_column(Numeric(5, 2))  # furthest reading past it
    started_at: Mapped[datetime] = mapped_column(UtcDateTime(), index=True)
    ended_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
