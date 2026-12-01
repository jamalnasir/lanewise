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


class WorkspaceOut(BaseModel):
    tenant_id: uuid.UUID
    name: str
    role: Role


class MeOut(BaseModel):
    user: UserOut
    organization: OrgOut
    role: Role
    workspaces: list[WorkspaceOut]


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
    name: str = Field(min_length=1, max_length=160)


class MemberOut(BaseModel):
    user_id: uuid.UUID
    name: str
    email: str
    role: Role
    joined_at: datetime
    last_active_at: datetime | None
    is_you: bool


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
