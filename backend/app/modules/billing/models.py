"""Prepaid Lanewise credit: one wallet per company and a ledger of every change to it.

The balance on the wallet always equals the sum of its entries; both change in the same
transaction. Postage is not here: carriers bill it to the company's own carrier accounts.
"""

import uuid
from decimal import Decimal
from enum import StrEnum

from sqlalchemy import Numeric, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin


class EntryKind(StrEnum):
    CREDIT = "credit"  # added by card through Stripe
    LABEL_FEE = "label_fee"  # taken when a label is bought
    LABEL_REFUND = "label_refund"  # given back when that label is voided
    ADJUSTMENT = "adjustment"  # made by Lanewise (corrections, goodwill)


class Wallet(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "wallets"
    # One wallet per company.
    tenant_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True, unique=True)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    balance: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=Decimal("0"))
    currency: Mapped[str] = mapped_column(String(3), default="USD")
    # Admins are emailed when a label fee takes the balance below this.
    low_balance_alert: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=Decimal("10"))


class WalletEntry(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "wallet_entries"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    kind: Mapped[str] = mapped_column(String(20))
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2))  # + adds credit, - takes it
    balance_after: Mapped[Decimal] = mapped_column(Numeric(12, 2))
    description: Mapped[str] = mapped_column(String(300))
    shipment_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True, index=True)
    # Makes each change happen once: the Stripe Checkout session, or the label it was for.
    reference: Mapped[str | None] = mapped_column(String(200), unique=True, nullable=True)
    receipt_url: Mapped[str] = mapped_column(String(500), default="")
    created_by_name: Mapped[str] = mapped_column(String(120), default="")
