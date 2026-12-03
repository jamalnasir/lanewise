"""Customer portal: read-only sign-in for a company's own customers (a 3PL's clients).

Portal accounts are kept apart from staff accounts on purpose. A portal user isn't a member of
the company, can't call staff endpoints (their tokens have their own audience), and only ever
sees data for the one customer they belong to.

    PortalUser      one person at a customer, signing in at /portal/<company slug>
    PortalSession   one signed-in browser; revoked on sign-out or when access is removed
    PortalToken     a one-time link to set a password (invitation or reset)
"""

import uuid
from datetime import datetime

from sqlalchemy import JSON, ForeignKey, String, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import ControlBase, TimestampMixin, UtcDateTime, utcnow


class PortalUser(TimestampMixin, ControlBase):
    __tablename__ = "portal_users"
    __table_args__ = (UniqueConstraint("tenant_id", "email", name="uq_portal_user_email"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), index=True
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)  # in the company database
    email: Mapped[str] = mapped_column(String(254))  # lower-cased
    name: Mapped[str] = mapped_column(String(160), default="")
    password_hash: Mapped[str] = mapped_column(String(255), default="")  # "" until they set one
    is_active: Mapped[bool] = mapped_column(default=True)
    invited_by: Mapped[str] = mapped_column(String(160), default="")
    last_login_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    # Email alerts they turned off ({"delivered": false, ...}); anything missing is on.
    alerts: Mapped[dict[str, bool]] = mapped_column(JSON, default=dict)
    # SKUs already reported as running low, so each is mentioned once until it recovers.
    low_stock_sent: Mapped[list[str]] = mapped_column(JSON, default=list)


class PortalSession(ControlBase):
    __tablename__ = "portal_sessions"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    portal_user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("portal_users.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime())
    revoked_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    ip: Mapped[str] = mapped_column(String(64), default="")
    user_agent: Mapped[str] = mapped_column(String(300), default="")


class PortalToken(ControlBase):
    __tablename__ = "portal_tokens"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    portal_user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("portal_users.id", ondelete="CASCADE"), index=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    purpose: Mapped[str] = mapped_column(String(10))  # "invite" | "reset"
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime())
    used_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
