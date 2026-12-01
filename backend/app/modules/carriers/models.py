"""A company's own carrier accounts (company database).

Credentials are encrypted with app.core.crypto (purpose "carrier-credentials") and never
returned by the API. Accounts are deactivated rather than deleted, because shipments keep
pointing at the account that bought their label (needed to void or track it).
"""

import uuid
from datetime import datetime
from enum import StrEnum

from sqlalchemy import String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin, UtcDateTime


class CarrierCode(StrEnum):
    UPS = "ups"
    FEDEX = "fedex"
    USPS = "usps"
    DHL = "dhl"  # DHL Express


class CarrierEnvironment(StrEnum):
    SANDBOX = "sandbox"
    PRODUCTION = "production"


class CarrierAccount(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "carrier_accounts"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    carrier: Mapped[CarrierCode] = mapped_column(String(20))
    name: Mapped[str] = mapped_column(String(80))  # e.g. "UPS – Oakland DC"
    account_number: Mapped[str] = mapped_column(
        String(40)
    )  # UPS shipper number / FedEx account number
    environment: Mapped[CarrierEnvironment] = mapped_column(String(20))
    credentials_enc: Mapped[str] = mapped_column(String(2000))
    label_format: Mapped[str] = mapped_column(String(8), default="PDF")  # PDF | ZPL
    is_active: Mapped[bool] = mapped_column(default=True)
    last_verified_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    last_error: Mapped[str] = mapped_column(String(500), default="")
