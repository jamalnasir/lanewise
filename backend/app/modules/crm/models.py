import uuid
from datetime import date
from enum import StrEnum

from sqlalchemy import Boolean, Date, ForeignKey, Integer, String, Uuid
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


class Customer(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "customers"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(200))
    tier: Mapped[CustomerTier] = mapped_column(String(20), default=CustomerTier.SMB)
    status: Mapped[CustomerStatus] = mapped_column(String(20), default=CustomerStatus.ONBOARDING)
    locations_summary: Mapped[str] = mapped_column(String(200), default="")
    health_score: Mapped[int] = mapped_column(Integer, default=70)
    account_owner: Mapped[str] = mapped_column(String(120), default="")
    contact_preference: Mapped[str] = mapped_column(String(120), default="")
    payment_terms: Mapped[str] = mapped_column(String(60), default="Net 30")
    customer_since: Mapped[date | None] = mapped_column(Date, nullable=True)

    contacts: Mapped[list["Contact"]] = relationship(
        back_populates="customer", cascade="all, delete-orphan", lazy="selectin"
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

    customer: Mapped[Customer] = relationship(back_populates="contacts")
