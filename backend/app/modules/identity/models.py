"""Identity and tenant registry. All of these live in the shared control database.

An organization's id IS the tenant_id. Each organization has its own database, recorded in
TenantDatabase. A user can belong to several organizations; each signed-in session is bound
to exactly one of them, and requests are routed to that organization's database.
"""

import uuid
from datetime import date, datetime
from enum import StrEnum

from sqlalchemy import (
    JSON,
    Date,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    Uuid,
    false,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.db import ControlBase, TimestampMixin, UtcDateTime, utcnow


class Role(StrEnum):
    OWNER = "owner"
    ADMIN = "admin"
    OPERATIONS_MANAGER = "operations_manager"
    DISPATCHER = "dispatcher"
    CUSTOMER_SUCCESS = "customer_success"
    VIEWER = "viewer"


# Who may manage the team and organization settings.
ADMIN_ROLES = frozenset({Role.OWNER, Role.ADMIN})
# Who may create and change shipments.
OPERATOR_ROLES = frozenset(
    {Role.OWNER, Role.ADMIN, Role.OPERATIONS_MANAGER, Role.DISPATCHER, Role.CUSTOMER_SUCCESS}
)


class Organization(TimestampMixin, ControlBase):
    __tablename__ = "organizations"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(160))
    slug: Mapped[str] = mapped_column(String(80), unique=True)
    # Workspace policy: members must have two-factor authentication to use this workspace.
    require_two_factor: Mapped[bool] = mapped_column(default=False, server_default=false())
    # Customer portal users must set up two-step verification before they see anything.
    require_portal_two_factor: Mapped[bool] = mapped_column(default=False, server_default=false())


class User(TimestampMixin, ControlBase):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(254), unique=True)  # stored lower-cased
    name: Mapped[str] = mapped_column(String(160))
    password_hash: Mapped[str] = mapped_column(String(255))
    is_active: Mapped[bool] = mapped_column(default=True)
    last_login_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)

    # Two-factor (TOTP). Secrets are AES-GCM encrypted (app.core.mfa); two-factor is per
    # account, so it covers every workspace the person belongs to.
    totp_secret_enc: Mapped[str | None] = mapped_column(String(255), nullable=True)
    totp_pending_secret_enc: Mapped[str | None] = mapped_column(String(255), nullable=True)
    totp_enabled_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    totp_last_step: Mapped[int | None] = mapped_column(nullable=True)  # blocks code replay

    memberships: Mapped[list["Membership"]] = relationship(back_populates="user", lazy="selectin")

    @property
    def two_factor_enabled(self) -> bool:
        return self.totp_enabled_at is not None and self.totp_secret_enc is not None


class Membership(TimestampMixin, ControlBase):
    __tablename__ = "memberships"
    __table_args__ = (UniqueConstraint("user_id", "tenant_id", name="uq_membership_user_tenant"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), index=True
    )
    role: Mapped[Role] = mapped_column(String(32))

    user: Mapped[User] = relationship(back_populates="memberships")
    organization: Mapped[Organization] = relationship(lazy="selectin")


class AuthSession(ControlBase):
    """One signed-in device. Holds the current refresh token hash; rotated on every refresh.
    `family_id` links a chain of rotations so reuse of an old token revokes the whole chain."""

    __tablename__ = "auth_sessions"
    __table_args__ = (Index("ix_auth_sessions_user_tenant", "user_id", "tenant_id"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    tenant_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"))
    refresh_token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    # Hash of the previous refresh token, kept to detect replay of a rotated token.
    previous_token_hash: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    rotated_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    user_agent: Mapped[str] = mapped_column(String(300), default="")
    ip: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
    last_used_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime())
    revoked_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)


class Invitation(ControlBase):
    __tablename__ = "invitations"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), index=True
    )
    email: Mapped[str] = mapped_column(String(254))
    role: Mapped[Role] = mapped_column(String(32))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    invited_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime())
    accepted_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)


class PasswordResetToken(ControlBase):
    __tablename__ = "password_reset_tokens"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime())
    used_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)


class AuthEvent(ControlBase):
    """Security audit trail: sign-ins, failures, resets, invitations, role changes."""

    __tablename__ = "auth_events"
    __table_args__ = (Index("ix_auth_events_tenant_created", "tenant_id", "created_at"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    actor_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    kind: Mapped[str] = mapped_column(String(40))
    detail: Mapped[dict] = mapped_column(JSON, default=dict)
    ip: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)


class TenantDbStatus(StrEnum):
    PROVISIONING = "provisioning"
    ACTIVE = "active"
    FAILED = "failed"
    SUSPENDED = "suspended"


class TenantDatabase(ControlBase):
    """Where a company's database lives. Credentials are never stored here: `cluster` names a
    configured database server, and the URL is built from settings (Secrets Manager in AWS)."""

    __tablename__ = "tenant_databases"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True
    )
    db_name: Mapped[str] = mapped_column(String(63), unique=True)
    cluster: Mapped[str] = mapped_column(String(40), default="default")
    status: Mapped[TenantDbStatus] = mapped_column(String(20), default=TenantDbStatus.PROVISIONING)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
    migrated_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    last_error: Mapped[str] = mapped_column(String(500), default="")


class RecoveryCode(ControlBase):
    """Single-use backup codes for two-factor sign-in (lost phone). Only hashes are stored."""

    __tablename__ = "recovery_codes"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    code_hash: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
    used_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)


class ApiKey(ControlBase):
    """A key for calling the API from another system (no person signs in). Only a hash of the
    secret is kept; the secret is shown once when the key is created."""

    __tablename__ = "api_keys"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(80))
    prefix: Mapped[str] = mapped_column(String(16))  # shown in the list: "lw_ab12cd34"
    secret_hash: Mapped[str] = mapped_column(String(64), unique=True)
    # The role the key acts with: "viewer" (read only) or "operations_manager" (read and write).
    role: Mapped[str] = mapped_column(String(32))
    # "live" or "test". A test key only reaches carrier sandbox accounts and test carriers,
    # pays no Lanewise fees and doesn't update store orders or email return labels.
    mode: Mapped[str] = mapped_column(String(8), default="live", server_default="live")
    # The API version (app.core.versioning) used when a request sends no Lanewise-Version.
    api_version: Mapped[str] = mapped_column(
        String(10), default="2026-12-03", server_default="2026-12-03"
    )
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)


class ApiKeyUsage(ControlBase):
    """Requests made with one key on one day (UTC). `errors` counts 4xx/5xx answers, including
    `limited` (429: over the key's per-minute rate limit)."""

    __tablename__ = "api_key_usage"

    key_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("api_keys.id", ondelete="CASCADE"), primary_key=True
    )
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    requests: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    errors: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    limited: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


class ApiRequest(ControlBase):
    """One request made with an API key, kept 30 days for debugging (Settings › Developers).
    Never the request or response body: only what's needed to find and explain a call."""

    __tablename__ = "api_requests"
    __table_args__ = (Index("ix_api_requests_tenant_created", "tenant_id", "created_at"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    key_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("api_keys.id", ondelete="CASCADE"), index=True
    )
    tenant_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow, index=True)
    request_id: Mapped[str] = mapped_column(String(32), index=True)  # Lanewise-Request-Id
    method: Mapped[str] = mapped_column(String(8))
    path: Mapped[str] = mapped_column(String(300))
    query: Mapped[str] = mapped_column(String(500), default="")
    status: Mapped[int] = mapped_column(Integer)
    duration_ms: Mapped[int] = mapped_column(Integer)
    ip: Mapped[str] = mapped_column(String(64), default="")
    user_agent: Mapped[str] = mapped_column(String(200), default="")
    error: Mapped[str] = mapped_column(String(300), default="")  # the message, for 4xx/5xx
    api_version: Mapped[str] = mapped_column(String(10), default="", server_default="")
    deprecated: Mapped[bool] = mapped_column(default=False, server_default=false())
