"""Scheduled reports: an Analytics view emailed to teammates daily, weekly or monthly."""

import uuid
from datetime import datetime

from sqlalchemy import JSON, Boolean, Integer, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin, UtcDateTime


class ScheduledReport(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "scheduled_reports"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    report: Mapped[str] = mapped_column(String(20))  # operations | on_time | revenue
    frequency: Mapped[str] = mapped_column(String(10))  # daily | weekly | monthly
    weekday: Mapped[int] = mapped_column(Integer, default=0)  # 0 = Monday (weekly)
    month_day: Mapped[int] = mapped_column(Integer, default=1)  # 1-28 (monthly)
    send_time: Mapped[str] = mapped_column(String(5), default="07:00")  # HH:MM, local
    time_zone: Mapped[str] = mapped_column(String(64), default="UTC")
    recipients: Mapped[list[str]] = mapped_column(JSON, default=list)  # user ids (members)
    format: Mapped[str] = mapped_column(String(10), default="pdf")  # pdf | xlsx | csv | link
    include_summary: Mapped[bool] = mapped_column(Boolean, default=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    next_run_at: Mapped[datetime] = mapped_column(UtcDateTime(), index=True)
    last_sent_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    last_error: Mapped[str] = mapped_column(String(300), default="")
    created_by: Mapped[uuid.UUID] = mapped_column(Uuid)
    created_by_name: Mapped[str] = mapped_column(String(120), default="")
