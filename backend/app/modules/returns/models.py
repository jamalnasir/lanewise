"""Returns (RMAs): a buyer or the team asks to send a delivered shipment back.

Approving a return creates a *return shipment* (the original route reversed), which is labelled
like any other shipment. Its label is emailed to the buyer.
"""

import uuid
from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import JSON, ForeignKey, String, Text, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin, UtcDateTime


class ReturnStatus(StrEnum):
    REQUESTED = "requested"  # by the buyer, waiting for the team
    APPROVED = "approved"  # return shipment created, no label yet
    LABEL_CREATED = "label_created"  # label bought (and emailed to the buyer)
    RECEIVED = "received"
    REJECTED = "rejected"


OPEN_STATUSES = (ReturnStatus.REQUESTED, ReturnStatus.APPROVED, ReturnStatus.LABEL_CREATED)


class ReturnReason(StrEnum):
    DAMAGED = "damaged"
    WRONG_ITEM = "wrong_item"
    NOT_AS_DESCRIBED = "not_as_described"
    DOESNT_FIT = "doesnt_fit"
    NO_LONGER_NEEDED = "no_longer_needed"
    OTHER = "other"


class ReturnRequest(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "return_requests"
    __table_args__ = (UniqueConstraint("tenant_id", "number", name="uq_return_tenant_number"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    number: Mapped[str] = mapped_column(String(20), index=True)  # RMA-1001
    shipment_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("shipments.id", ondelete="CASCADE"), index=True
    )
    return_shipment_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("shipments.id", ondelete="SET NULL"), nullable=True, index=True
    )
    status: Mapped[ReturnStatus] = mapped_column(
        String(20), default=ReturnStatus.REQUESTED, index=True
    )
    reason: Mapped[ReturnReason] = mapped_column(String(30))
    notes: Mapped[str] = mapped_column(Text, default="")
    # [{title, quantity}]
    items: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    # buyer (return page) | staff | customer (the shipper, from the customer portal)
    requested_by: Mapped[str] = mapped_column(String(20), default="staff")
    contact_email: Mapped[str] = mapped_column(String(254), default="")
    decision_note: Mapped[str] = mapped_column(String(500), default="")
    label_emailed_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    received_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
