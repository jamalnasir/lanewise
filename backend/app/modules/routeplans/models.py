"""Multi-stop route plans (company database): a driver's day of stops from a depot."""

import uuid
from datetime import date, datetime, time
from enum import StrEnum

from sqlalchemy import (
    JSON,
    Date,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    Time,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.db import TenantBase, TenantMixin, TimestampMixin, UtcDateTime


class PlanStatus(StrEnum):
    DRAFT = "draft"
    SCHEDULED = "scheduled"
    DISPATCHED = "dispatched"
    COMPLETED = "completed"


class RoutePlan(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "route_plans"
    __table_args__ = (UniqueConstraint("tenant_id", "code", name="uq_route_plan_tenant_code"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    code: Mapped[str] = mapped_column(String(20))  # R-1042
    name: Mapped[str] = mapped_column(String(120))
    plan_date: Mapped[date] = mapped_column(Date, index=True)
    depart_time: Mapped[time] = mapped_column(Time)  # local time at the depot
    depot_name: Mapped[str] = mapped_column(String(160))
    depot_lat: Mapped[float] = mapped_column(Float)
    depot_lng: Mapped[float] = mapped_column(Float)
    driver_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("drivers.id", ondelete="SET NULL"), nullable=True
    )
    vehicle_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("vehicles.id", ondelete="SET NULL"), nullable=True
    )
    status: Mapped[PlanStatus] = mapped_column(String(20), default=PlanStatus.DRAFT)
    # The optimizer's proposal: stop ids in the suggested order, until applied or dismissed.
    suggested_order: Mapped[list[str] | None] = mapped_column(JSON, nullable=True)
    suggested_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)

    stops: Mapped[list["RouteStop"]] = relationship(
        back_populates="plan",
        cascade="all, delete-orphan",
        order_by="RouteStop.position",
        lazy="selectin",
    )


class RouteStop(TenantMixin, TenantBase):
    __tablename__ = "route_stops"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    plan_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("route_plans.id", ondelete="CASCADE"), index=True
    )
    position: Mapped[int] = mapped_column(Integer)
    name: Mapped[str] = mapped_column(String(160))  # e.g. "Harborline · Emeryville"
    customer_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("customers.id", ondelete="SET NULL"), nullable=True
    )
    shipment_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("shipments.id", ondelete="SET NULL"), nullable=True
    )
    address: Mapped[str] = mapped_column(String(200), default="")
    city: Mapped[str] = mapped_column(String(120), default="")
    lat: Mapped[float] = mapped_column(Float)
    lng: Mapped[float] = mapped_column(Float)
    window_start: Mapped[time] = mapped_column(Time)
    window_end: Mapped[time] = mapped_column(Time)
    service_minutes: Mapped[int] = mapped_column(Integer, default=15)
    notes: Mapped[str] = mapped_column(Text, default="")

    plan: Mapped[RoutePlan] = relationship(back_populates="stops")
