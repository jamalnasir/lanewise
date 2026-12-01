"""Control-database index from carrier tracking number to company.

Carrier webhooks identify a parcel only by tracking number, so before we can open the right
company database we look the number up here. Written when a label is bought.
"""

import uuid
from datetime import datetime

from sqlalchemy import ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import ControlBase, UtcDateTime, utcnow


class TrackingIndex(ControlBase):
    __tablename__ = "tracking_index"

    tracking_number: Mapped[str] = mapped_column(String(64), primary_key=True)
    carrier: Mapped[str] = mapped_column(String(40), default="")
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
