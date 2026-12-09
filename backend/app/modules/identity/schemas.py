import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, EmailStr, Field

from app.modules.identity.models import Role

PASSWORD_MIN = 10


def _check_password(value: str) -> str:
    if len(value) < PASSWORD_MIN:
        raise ValueError(f"Password must be at least {PASSWORD_MIN} characters")
    if value.strip() != value:
        raise ValueError("Password cannot start or end with a space")
    return value


NewPassword = Annotated[
    str, Field(min_length=PASSWORD_MIN, max_length=128), AfterValidator(_check_password)
]


class SignupIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    email: EmailStr
    password: NewPassword
    company_name: str = Field(min_length=1, max_length=160)


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)
    tenant_id: uuid.UUID | None = None  # pick a workspace; defaults to the most recent


class RefreshIn(BaseModel):
    refresh_token: str = Field(min_length=10, max_length=200)


class SwitchIn(BaseModel):
    tenant_id: uuid.UUID


class ForgotIn(BaseModel):
    email: EmailStr


class ResetIn(BaseModel):
    token: str = Field(min_length=10, max_length=200)
    password: NewPassword


class AcceptInviteIn(BaseModel):
    token: str = Field(min_length=10, max_length=200)
    password: str = Field(min_length=1, max_length=128)
    name: str | None = Field(default=None, max_length=160)  # required for new accounts
    code: str | None = Field(default=None, max_length=20)  # existing accounts with two-factor


class MfaChallengeOut(BaseModel):
    """Password accepted; a second factor is needed. Send the token and a code to
    /v1/auth/login/verify within 5 minutes."""

    mfa_required: Literal[True] = True
    mfa_token: str
    methods: list[Literal["totp", "recovery_code"]] = ["totp", "recovery_code"]


class LoginVerifyIn(BaseModel):
    mfa_token: str = Field(min_length=10, max_length=2000)
    code: str = Field(min_length=6, max_length=20)


class TwoFactorSetupOut(BaseModel):
    secret: str
    otpauth_uri: str


class TwoFactorCodeIn(BaseModel):
    code: str = Field(min_length=6, max_length=20)


class TwoFactorDisableIn(BaseModel):
    password: str = Field(min_length=1, max_length=128)
    code: str = Field(min_length=6, max_length=20)


class RecoveryCodesOut(BaseModel):
    recovery_codes: list[str]


class TwoFactorStatusOut(BaseModel):
    enabled: bool
    enabled_at: datetime | None
    recovery_codes_remaining: int
    required_by: list[str]  # workspaces whose policy requires it


class TokenOut(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int
    refresh_token: str
    refresh_expires_at: datetime


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    name: str
    email: str


class OrgOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    name: str
    slug: str
    created_at: datetime
    require_two_factor: bool = False
    require_portal_two_factor: bool = False


class WorkspaceOut(BaseModel):
    tenant_id: uuid.UUID
    name: str
    role: Role


class MeOut(BaseModel):
    user: UserOut
    organization: OrgOut
    role: Role
    workspaces: list[WorkspaceOut]
    two_factor_enabled: bool
    # True when this workspace requires two-factor and the user hasn't set it up: business
    # endpoints answer 403 two_factor_required until they do.
    two_factor_setup_required: bool
    access: dict[str, Literal["edit", "view"]] = Field(
        description="Areas of the app this role can use: edit (read and change) or view "
        "(read only). Areas left out are refused (403)."
    )


class InvitePreviewOut(BaseModel):
    organization_name: str
    email: str
    role: Role
    invited_by: str
    existing_account: bool


# ---------------------------------------------------------------- organization admin


class OrgDetailOut(OrgOut):
    member_count: int
    pending_invitations: int


class OrgUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=160)
    require_two_factor: bool | None = None
    require_portal_two_factor: bool | None = Field(
        default=None, description="Customer portal users must set up two-step verification"
    )


class MemberOut(BaseModel):
    user_id: uuid.UUID
    name: str
    email: str
    role: Role
    joined_at: datetime
    last_active_at: datetime | None
    is_you: bool
    two_factor_enabled: bool


class RoleUpdate(BaseModel):
    role: Role


class InvitationIn(BaseModel):
    email: EmailStr
    role: Role = Role.DISPATCHER


class InvitationOut(BaseModel):
    id: uuid.UUID
    email: str
    role: Role
    invited_by: str
    created_at: datetime
    expires_at: datetime
    status: Literal["pending", "expired"]


class SessionOut(BaseModel):
    id: uuid.UUID
    user_agent: str
    ip: str
    created_at: datetime
    last_used_at: datetime
    current: bool


class AuthEventOut(BaseModel):
    kind: str
    user_name: str | None
    actor_name: str | None
    detail: dict
    ip: str
    created_at: datetime
