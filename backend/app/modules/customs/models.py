"""Customs declarations for international shipments (company database).

One declaration per shipment, with the commercial invoice lines. It is locked while the
shipment has an active label, because the carrier already filed it.
"""

import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import Date, ForeignKey, Integer, Numeric, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.db import TenantBase, TenantMixin, TimestampMixin


class CustomsDeclaration(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "customs_declarations"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    shipment_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("shipments.id", ondelete="CASCADE"), unique=True, index=True
    )
    contents_type: Mapped[str] = mapped_column(String(20))
    incoterm: Mapped[str] = mapped_column(String(3), default="DAP")
    currency: Mapped[str] = mapped_column(String(3), default="USD")
    invoice_number: Mapped[str] = mapped_column(String(35))
    invoice_date: Mapped[date] = mapped_column(Date)
    exporter_tax_id: Mapped[str] = mapped_column(String(40), default="")
    importer_tax_id: Mapped[str] = mapped_column(String(40), default="")

    items: Mapped[list["CustomsItemRow"]] = relationship(
        back_populates="declaration",
        cascade="all, delete-orphan",
        order_by="CustomsItemRow.position",
        lazy="selectin",
    )


class CustomsItemRow(TenantMixin, TenantBase):
    __tablename__ = "customs_items"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    declaration_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("customs_declarations.id", ondelete="CASCADE"), index=True
    )
    position: Mapped[int] = mapped_column(Integer)
    description: Mapped[str] = mapped_column(String(105))
    quantity: Mapped[int] = mapped_column(Integer)
    unit_value: Mapped[Decimal] = mapped_column(Numeric(12, 2))
    weight_lb: Mapped[Decimal] = mapped_column(Numeric(10, 3))  # per unit
    origin_country: Mapped[str] = mapped_column(String(2))
    hs_code: Mapped[str] = mapped_column(String(12), default="")
    sku: Mapped[str] = mapped_column(String(35), default="")

    declaration: Mapped[CustomsDeclaration] = relationship(back_populates="items")
