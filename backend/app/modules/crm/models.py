import uuid
from datetime import date
from decimal import Decimal
from enum import StrEnum

from sqlalchemy import Boolean, Date, ForeignKey, Integer, Numeric, String, Text, Uuid, false
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.db import TenantBase, TenantMixin, TimestampMixin


class CustomerTier(StrEnum):
    ENTERPRISE = "enterprise"
    MID_MARKET = "mid_market"
    SMB = "smb"


class CustomerStatus(StrEnum):
    ONBOARDING = "onboarding"
    ACTIVE = "active"
    GROWING = "growing"
    AT_RISK = "at_risk"
    CHURNED = "churned"


class ContactRole(StrEnum):
    PRIMARY = "primary"
    BILLING = "billing"
    OPERATIONS = "operations"
    OTHER = "other"


class Customer(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "customers"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(200))
    tier: Mapped[CustomerTier] = mapped_column(String(20), default=CustomerTier.SMB)
    status: Mapped[CustomerStatus] = mapped_column(String(20), default=CustomerStatus.ONBOARDING)
    # Free text from before customer locations existed; derived from them when there are any.
    locations_summary: Mapped[str] = mapped_column(String(200), default="")
    health_score: Mapped[int] = mapped_column(Integer, default=70)
    # Display copy of the owner's name; account_owner_id is the workspace member.
    account_owner: Mapped[str] = mapped_column(String(120), default="")
    account_owner_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    contact_preference: Mapped[str] = mapped_column(String(120), default="")
    payment_terms: Mapped[str] = mapped_column(String(60), default="Net 30")
    customer_since: Mapped[date | None] = mapped_column(Date, nullable=True)

    legal_name: Mapped[str] = mapped_column(String(200), default="", server_default="")
    website: Mapped[str] = mapped_column(String(200), default="", server_default="")
    industry: Mapped[str] = mapped_column(String(60), default="", server_default="")
    headquarters: Mapped[str] = mapped_column(String(300), default="", server_default="")
    credit_limit: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    notes: Mapped[str] = mapped_column(Text, default="", server_default="")
    weekly_report: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    # Company-local date of the last weekly on-time report, so the worker sends it once.
    weekly_report_sent_on: Mapped[date | None] = mapped_column(Date, nullable=True)

    contacts: Mapped[list["Contact"]] = relationship(
        back_populates="customer", cascade="all, delete-orphan", lazy="selectin"
    )
    locations: Mapped[list["CustomerLocation"]] = relationship(
        cascade="all, delete-orphan", lazy="selectin", order_by="CustomerLocation.created_at"
    )
    contracts: Mapped[list["CustomerContract"]] = relationship(
        cascade="all, delete-orphan", lazy="selectin", order_by="CustomerContract.renews_on"
    )


class Contact(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "contacts"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    customer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("customers.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(160))
    title: Mapped[str] = mapped_column(String(160), default="")
    email: Mapped[str] = mapped_column(String(254), default="")
    phone: Mapped[str] = mapped_column(String(40), default="")
    is_primary: Mapped[bool] = mapped_column(Boolean, default=False)
    role: Mapped[ContactRole] = mapped_column(
        String(20), default=ContactRole.OTHER, server_default="other"
    )

    customer: Mapped[Customer] = relationship(back_populates="contacts")


class CustomerLocation(TenantMixin, TimestampMixin, TenantBase):
    """A customer's ship-to / pick-up site with its receiving rules."""

    __tablename__ = "customer_locations"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    customer_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("customers.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(160))
    line1: Mapped[str] = mapped_column(String(200), default="")
    city: Mapped[str] = mapped_column(String(120), default="")
    region: Mapped[str] = mapped_column(String(60), default="")
    postal_code: Mapped[str] = mapped_column(String(20), default="")
    country: Mapped[str] = mapped_column(String(2), default="US")
    receiving_hours: Mapped[str] = mapped_column(String(120), default="")
    dock_notes: Mapped[str] = mapped_column(Text, default="")


class CustomerContract(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "customer_contracts"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    customer_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("customers.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(160))
    starts_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    renews_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    notes: Mapped[str] = mapped_column(Text, default="")
    document_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("documents.id", ondelete="SET NULL"), nullable=True
    )
