"""Telematics (GPS / ELD) connections and the latest readings they report.

A company connects Samsara or Motive in Settings › Integrations with an API token, which is
stored encrypted. The worker polls each connection and keeps one row per matched vehicle
(latest position, speed, heading, fuel) and per matched driver (hours-of-service clocks).
"""

import uuid
from datetime import datetime

from sqlalchemy import Float, ForeignKey, Integer, String, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin, UtcDateTime

PROVIDERS = ("samsara", "motive")


class TelematicsConnection(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "telematics_connections"
    __table_args__ = (UniqueConstraint("tenant_id", "provider"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    provider: Mapped[str] = mapped_column(String(20))  # samsara | motive
    credentials_enc: Mapped[str] = mapped_column(String(2000))
    is_active: Mapped[bool] = mapped_column(default=True)
    last_synced_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    last_error: Mapped[str] = mapped_column(String(500), default="")
    vehicles_seen: Mapped[int] = mapped_column(Integer, default=0)
    vehicles_matched: Mapped[int] = mapped_column(Integer, default=0)
    drivers_seen: Mapped[int] = mapped_column(Integer, default=0)
    drivers_matched: Mapped[int] = mapped_column(Integer, default=0)


class VehiclePosition(TenantMixin, TimestampMixin, TenantBase):
    """The latest reading for a vehicle, as its telematics provider reported it."""

    __tablename__ = "vehicle_positions"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    vehicle_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("vehicles.id", ondelete="CASCADE"), unique=True, index=True
    )
    provider: Mapped[str] = mapped_column(String(20))
    external_id: Mapped[str] = mapped_column(String(60))
    lat: Mapped[float] = mapped_column(Float)
    lon: Mapped[float] = mapped_column(Float)
    speed_mph: Mapped[float | None] = mapped_column(Float, nullable=True)
    heading: Mapped[float | None] = mapped_column(Float, nullable=True)
    location: Mapped[str] = mapped_column(String(200), default="")
    fuel_pct: Mapped[int | None] = mapped_column(Integer, nullable=True)
    recorded_at: Mapped[datetime] = mapped_column(UtcDateTime())


class DriverHos(TenantMixin, TimestampMixin, TenantBase):
    """A driver's hours-of-service clocks from their ELD (seconds of time left)."""

    __tablename__ = "driver_hos"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    driver_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("drivers.id", ondelete="CASCADE"), unique=True, index=True
    )
    provider: Mapped[str] = mapped_column(String(20))
    external_id: Mapped[str] = mapped_column(String(60))
    duty_status: Mapped[str] = mapped_column(String(20))  # driving|on_duty|off_duty|sleeper|""
    drive_left_s: Mapped[int | None] = mapped_column(Integer, nullable=True)
    shift_left_s: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cycle_left_s: Mapped[int | None] = mapped_column(Integer, nullable=True)
    recorded_at: Mapped[datetime] = mapped_column(UtcDateTime())
