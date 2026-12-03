"""Company settings kept in the company's own database: profile, operating defaults,
customer-facing identity, billing details, locations, and each person's notification choices.
(The workspace name and members live in the control database.)"""

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import JSON, Date, Integer, String, Text, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin, UtcDateTime


class CompanyProfile(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "company_profiles"
    __table_args__ = (UniqueConstraint("tenant_id", name="uq_company_profile_tenant"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    # Company details (documents, invoices, customer messages)
    legal_name: Mapped[str] = mapped_column(String(200), default="")
    tagline: Mapped[str] = mapped_column(String(200), default="")  # "Regional carrier · Oakland"
    founded_year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    usdot_number: Mapped[str] = mapped_column(String(20), default="")
    mc_number: Mapped[str] = mapped_column(String(20), default="")
    headquarters: Mapped[str] = mapped_column(String(300), default="")
    phone: Mapped[str] = mapped_column(String(40), default="")
    website: Mapped[str] = mapped_column(String(200), default="")
    logo_key: Mapped[str] = mapped_column(String(300), default="")
    logo_type: Mapped[str] = mapped_column(String(60), default="")
    # "#1f6feb": buttons and links on the customer portal and tracking page ("" = Lanewise's)
    brand_color: Mapped[str] = mapped_column(String(7), default="", server_default="")
    # Operating defaults
    time_zone: Mapped[str] = mapped_column(String(60), default="America/Los_Angeles")
    distance_unit: Mapped[str] = mapped_column(String(4), default="mi")  # mi | km
    weight_unit: Mapped[str] = mapped_column(String(4), default="lb")  # lb | kg
    temperature_unit: Mapped[str] = mapped_column(String(2), default="F")  # F | C
    # Sensor alerts: offline after this long without a reading (on a moving shipment), and the
    # battery level that counts as low.
    sensor_offline_minutes: Mapped[int] = mapped_column(Integer, default=60, server_default="60")
    sensor_low_battery_pct: Mapped[int] = mapped_column(Integer, default=20, server_default="20")
    currency: Mapped[str] = mapped_column(String(3), default="USD")
    week_start: Mapped[str] = mapped_column(String(10), default="monday")  # monday | sunday
    operating_days: Mapped[list[str]] = mapped_column(
        JSON, default=lambda: ["mon", "tue", "wed", "thu", "fri", "sat"]
    )
    opens_at: Mapped[str] = mapped_column(String(5), default="05:00")
    closes_at: Mapped[str] = mapped_column(String(5), default="21:00")
    service_area: Mapped[list[str]] = mapped_column(JSON, default=list)  # counties, metros...
    # Customer-facing identity
    sender_name: Mapped[str] = mapped_column(String(120), default="")
    reply_to: Mapped[str] = mapped_column(String(254), default="")
    sms_number: Mapped[str] = mapped_column(String(40), default="")
    include_tracking_link: Mapped[bool] = mapped_column(default=True)
    # Billing details
    billing_contact: Mapped[str] = mapped_column(String(160), default="")
    invoice_email: Mapped[str] = mapped_column(String(254), default="")
    purchase_order: Mapped[str] = mapped_column(String(60), default="")
    billing_address: Mapped[str] = mapped_column(String(300), default="")
    tax_id: Mapped[str] = mapped_column(String(40), default="")
    # The worker emails the operations brief once a day.
    brief_sent_on: Mapped[date | None] = mapped_column(Date, nullable=True)


class Location(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "locations"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(120))  # "Oakland DC"
    kind: Mapped[str] = mapped_column(String(20), default="hub")  # dc|hub|cross_dock|yard|office
    line1: Mapped[str] = mapped_column(String(160), default="")
    city: Mapped[str] = mapped_column(String(120), default="")
    region: Mapped[str] = mapped_column(String(40), default="")
    postal_code: Mapped[str] = mapped_column(String(20), default="")
    country: Mapped[str] = mapped_column(String(2), default="US")
    docks: Mapped[int] = mapped_column(Integer, default=0)
    is_headquarters: Mapped[bool] = mapped_column(default=False)
    notes: Mapped[str] = mapped_column(Text, default="")
    is_active: Mapped[bool] = mapped_column(default=True)


class NotificationPreference(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "notification_preferences"
    __table_args__ = (UniqueConstraint("tenant_id", "user_id", name="uq_notification_pref_user"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    # {"critical_exceptions": {"in_app": true, "email": true}, ...}
    channels: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    quiet_hours: Mapped[bool] = mapped_column(default=False)
    quiet_start: Mapped[str] = mapped_column(String(5), default="22:00")
    quiet_end: Mapped[str] = mapped_column(String(5), default="06:00")
    digest: Mapped[bool] = mapped_column(default=False)  # bundle routine emails
    digest_queue: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    last_digest_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
