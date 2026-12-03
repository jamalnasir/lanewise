"""Identity use cases. Each public function commits its own transaction."""

import base64
import hashlib
import hmac
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import mfa
from app.core.config import get_settings
from app.core.db import utcnow
from app.core.email import EmailMessage, EmailSender
from app.core.errors import Conflict, DomainError, NotFound
from app.core.ratelimit import mfa_limiter
from app.core.security import (
    InvalidToken,
    create_access_token,
    create_mfa_token,
    decode_mfa_token,
    hash_password,
    hash_token,
    new_opaque_token,
    password_needs_rehash,
    verify_password,
)
from app.modules.identity.models import (
    AuthEvent,
    AuthSession,
    Invitation,
    Membership,
    Organization,
    PasswordResetToken,
    RecoveryCode,
    Role,
    User,
)
from app.modules.identity.schemas import MfaChallengeOut, TokenOut


class Unauthorized(DomainError):
    status_code = 401
    code = "unauthorized"


class Forbidden(DomainError):
    status_code = 403
    code = "forbidden"


@dataclass(frozen=True)
class ClientInfo:
    ip: str = ""
    user_agent: str = ""


def _aware(dt: datetime) -> datetime:
    """SQLite returns naive datetimes; treat them as UTC so comparisons work in tests."""
    return dt if dt.tzinfo else dt.replace(tzinfo=utcnow().tzinfo)


def normalize_email(email: str) -> str:
    return email.strip().lower()


async def _record(
    session: AsyncSession,
    kind: str,
    *,
    tenant_id: uuid.UUID | None = None,
    user_id: uuid.UUID | None = None,
    actor_id: uuid.UUID | None = None,
    client: ClientInfo | None = None,
    **detail: object,
) -> None:
    session.add(
        AuthEvent(
            kind=kind,
            tenant_id=tenant_id,
            user_id=user_id,
            actor_id=actor_id,
            ip=(client.ip if client else ""),
            detail={k: str(v) for k, v in detail.items()},
        )
    )


async def _unique_slug(session: AsyncSession, name: str) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:60] or "workspace"
    slug = base
    while await session.scalar(select(Organization.id).where(Organization.slug == slug)):
        slug = f"{base}-{secrets.token_hex(2)}"
    return slug


async def _user_by_email(session: AsyncSession, email: str) -> User | None:
    return await session.scalar(select(User).where(User.email == normalize_email(email)))


async def _membership(
    session: AsyncSession, user_id: uuid.UUID, tenant_id: uuid.UUID
) -> Membership | None:
    return await session.scalar(
        select(Membership).where(Membership.user_id == user_id, Membership.tenant_id == tenant_id)
    )


async def _issue_tokens(
    session: AsyncSession, user: User, membership: Membership, client: ClientInfo
) -> TokenOut:
    s = get_settings()
    refresh, refresh_hash = new_opaque_token()
    auth_session = AuthSession(
        user_id=user.id,
        tenant_id=membership.tenant_id,
        refresh_token_hash=refresh_hash,
        user_agent=client.user_agent[:300],
        ip=client.ip[:64],
        expires_at=utcnow() + timedelta(days=s.refresh_token_ttl_days),
    )
    session.add(auth_session)
    await session.flush()
    access, ttl = create_access_token(
        user.id, membership.tenant_id, str(membership.role), auth_session.id
    )
    return TokenOut(
        access_token=access,
        expires_in=ttl,
        refresh_token=refresh,
        refresh_expires_at=auth_session.expires_at,
    )


# ---------------------------------------------------------------- sign-up / sign-in


async def signup(
    session: AsyncSession, name: str, email: str, password: str, company: str, client: ClientInfo
) -> TokenOut:
    from app.modules.identity.provisioning import create_tenant_database, registry_row

    email = normalize_email(email)
    if await _user_by_email(session, email):
        raise Conflict("An account with this email already exists. Sign in instead.")
    # The company's own database is created and migrated first; control rows are written
    # only once it exists, so a provisioning failure leaves no half-made workspace.
    tenant_id = uuid.uuid4()
    db_name = await create_tenant_database(tenant_id)
    org = Organization(
        id=tenant_id, name=company.strip(), slug=await _unique_slug(session, company)
    )
    user = User(email=email, name=name.strip(), password_hash=hash_password(password))
    session.add_all([org, user])
    await session.flush()
    session.add(registry_row(org.id, db_name))
    membership = Membership(user_id=user.id, tenant_id=org.id, role=Role.OWNER)
    session.add(membership)
    user.last_login_at = utcnow()
    tokens = await _issue_tokens(session, user, membership, client)
    await _record(session, "signup", tenant_id=org.id, user_id=user.id, client=client)
    await session.commit()
    return tokens


async def login(
    session: AsyncSession,
    email: str,
    password: str,
    tenant_id: uuid.UUID | None,
    client: ClientInfo,
) -> TokenOut | MfaChallengeOut:
    user = await _user_by_email(session, email)
    if not verify_password(user.password_hash if user else None, password) or not (
        user and user.is_active
    ):
        await _record(
            session,
            "login_failed",
            user_id=user.id if user else None,
            client=client,
            email=normalize_email(email),
        )
        await session.commit()
        raise Unauthorized("Email or password is incorrect")

    memberships = list(
        await session.scalars(select(Membership).where(Membership.user_id == user.id))
    )
    if not memberships:
        raise Forbidden("This account is not part of any workspace")
    if tenant_id:
        membership = next((m for m in memberships if m.tenant_id == tenant_id), None)
        if membership is None:
            raise Forbidden("You are not a member of that workspace")
    else:
        # Default to the workspace this user signed in to most recently.
        last = await session.scalar(
            select(AuthSession.tenant_id)
            .where(AuthSession.user_id == user.id)
            .order_by(AuthSession.created_at.desc())
            .limit(1)
        )
        membership = next((m for m in memberships if m.tenant_id == last), memberships[0])

    if password_needs_rehash(user.password_hash):
        user.password_hash = hash_password(password)

    if user.two_factor_enabled:
        # Password was right; the session is only issued after the second factor.
        await session.commit()
        return MfaChallengeOut(mfa_token=create_mfa_token(user.id, membership.tenant_id))

    user.last_login_at = utcnow()
    tokens = await _issue_tokens(session, user, membership, client)
    await _record(session, "login", tenant_id=membership.tenant_id, user_id=user.id, client=client)
    await session.commit()
    return tokens


async def demo_login(
    session: AsyncSession, email: str, client: ClientInfo
) -> TokenOut | MfaChallengeOut:
    """Sign in to a demo account without its password (only where demo sign-in is on; the
    caller checks). An account with two-factor on still needs its code."""
    from app.modules.identity.demo import DEMO_EMAILS, DEMO_TENANT_ID

    user = await _user_by_email(session, email)
    if user is None or not user.is_active or user.email not in DEMO_EMAILS:
        raise NotFound("No such demo account. Run the seed script first.")
    membership = await session.scalar(
        select(Membership).where(
            Membership.user_id == user.id, Membership.tenant_id == DEMO_TENANT_ID
        )
    )
    if membership is None:
        raise NotFound("No such demo account. Run the seed script first.")
    if user.two_factor_enabled:
        return MfaChallengeOut(mfa_token=create_mfa_token(user.id, membership.tenant_id))
    user.last_login_at = utcnow()
    tokens = await _issue_tokens(session, user, membership, client)
    await _record(
        session, "login", tenant_id=membership.tenant_id, user_id=user.id, client=client, demo=True
    )
    await session.commit()
    return tokens


async def login_verify(
    session: AsyncSession, mfa_token: str, code: str, client: ClientInfo
) -> TokenOut:
    """Second step of sign-in: exchange the challenge token + a TOTP or recovery code."""
    try:
        user_id, tenant_id = decode_mfa_token(mfa_token)
    except InvalidToken as exc:
        raise Unauthorized("That sign-in attempt expired. Enter your password again.") from exc
    await mfa_limiter.hit(f"mfa:{user_id}")
    user = await session.get(User, user_id)
    membership = await _membership(session, user_id, tenant_id)
    if user is None or not user.is_active or membership is None or not user.two_factor_enabled:
        raise Unauthorized("That sign-in attempt expired. Enter your password again.")
    if not await _check_second_factor(session, user, code):
        await _record(
            session, "two_factor_failed", tenant_id=tenant_id, user_id=user.id, client=client
        )
        await session.commit()
        raise Unauthorized("That code isn't right. Check your authenticator app and try again.")
    user.last_login_at = utcnow()
    tokens = await _issue_tokens(session, user, membership, client)
    await _record(session, "login", tenant_id=tenant_id, user_id=user.id, client=client, mfa="yes")
    await session.commit()
    return tokens


REFRESH_GRACE = timedelta(seconds=60)


def _next_refresh_token(previous: str) -> str:
    """The rotated token is derived from the previous one with a server key. A browser that
    sends two refreshes at once with the same token therefore gets the same new token back,
    instead of the second request looking like a stolen token being replayed."""
    digest = hmac.new(
        get_settings().jwt_secret.encode(), b"refresh:" + previous.encode(), hashlib.sha256
    ).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


async def refresh(session: AsyncSession, refresh_token: str, client: ClientInfo) -> TokenOut:
    """Rotate the refresh token. Presenting an already-rotated token after the short grace
    window means it was copied: the session is revoked so neither the thief nor the victim
    can keep using it."""
    token_hash = hash_token(refresh_token)
    auth = await session.scalar(
        select(AuthSession).where(AuthSession.refresh_token_hash == token_hash)
    )
    concurrent = False
    if auth is None:
        replayed = await session.scalar(
            select(AuthSession).where(AuthSession.previous_token_hash == token_hash)
        )
        within_grace = (
            replayed is not None
            and replayed.rotated_at is not None
            and utcnow() - _aware(replayed.rotated_at) <= REFRESH_GRACE
            and replayed.refresh_token_hash == hash_token(_next_refresh_token(refresh_token))
        )
        if replayed and replayed.revoked_at is None and within_grace:
            auth, concurrent = replayed, True  # parallel refresh from the same browser
        else:
            if replayed and replayed.revoked_at is None:
                replayed.revoked_at = utcnow()
                await _record(
                    session,
                    "refresh_reuse_detected",
                    tenant_id=replayed.tenant_id,
                    user_id=replayed.user_id,
                    client=client,
                )
                await session.commit()
            raise Unauthorized("Session expired. Sign in again.")
    if auth.revoked_at is not None or _aware(auth.expires_at) <= utcnow():
        raise Unauthorized("Session expired. Sign in again.")

    user = await session.get(User, auth.user_id)
    membership = await _membership(session, auth.user_id, auth.tenant_id)
    if user is None or not user.is_active or membership is None:
        auth.revoked_at = utcnow()
        await session.commit()
        raise Unauthorized("Session expired. Sign in again.")

    new_refresh = _next_refresh_token(refresh_token)
    if not concurrent:
        auth.previous_token_hash = auth.refresh_token_hash
        auth.refresh_token_hash = hash_token(new_refresh)
        auth.rotated_at = utcnow()
    auth.last_used_at = utcnow()
    if client.ip:
        auth.ip = client.ip[:64]
    access, ttl = create_access_token(user.id, auth.tenant_id, str(membership.role), auth.id)
    await session.commit()
    return TokenOut(
        access_token=access,
        expires_in=ttl,
        refresh_token=new_refresh,
        refresh_expires_at=_aware(auth.expires_at),
    )


async def logout(session: AsyncSession, refresh_token: str) -> None:
    await session.execute(
        update(AuthSession)
        .where(
            AuthSession.refresh_token_hash == hash_token(refresh_token),
            AuthSession.revoked_at.is_(None),
        )
        .values(revoked_at=utcnow())
    )
    await session.commit()


async def switch_workspace(
    session: AsyncSession,
    user_id: uuid.UUID,
    current_session_id: uuid.UUID,
    tenant_id: uuid.UUID,
    client: ClientInfo,
) -> TokenOut:
    user = await session.get(User, user_id)
    membership = await _membership(session, user_id, tenant_id)
    if user is None or membership is None:
        raise Forbidden("You are not a member of that workspace")
    current = await session.get(AuthSession, current_session_id)
    if current:
        current.revoked_at = utcnow()
    tokens = await _issue_tokens(session, user, membership, client)
    await session.commit()
    return tokens


async def me(session: AsyncSession, user_id: uuid.UUID, tenant_id: uuid.UUID):
    user = await session.get(User, user_id)
    if user is None:
        raise Unauthorized("Not signed in")
    memberships = list(
        await session.scalars(select(Membership).where(Membership.user_id == user_id))
    )
    current = next((m for m in memberships if m.tenant_id == tenant_id), None)
    if current is None:
        raise Unauthorized("Not signed in")
    return user, current, memberships


# ---------------------------------------------------------------- password reset


async def request_password_reset(
    session: AsyncSession, email: str, sender: EmailSender, client: ClientInfo
) -> None:
    """Always succeeds from the caller's point of view, so it can't be used to probe emails."""
    s = get_settings()
    user = await _user_by_email(session, email)
    if user is None or not user.is_active:
        return
    token, token_hash = new_opaque_token()
    session.add(
        PasswordResetToken(
            user_id=user.id,
            token_hash=token_hash,
            expires_at=utcnow() + timedelta(minutes=s.password_reset_ttl_minutes),
        )
    )
    await _record(session, "password_reset_requested", user_id=user.id, client=client)
    await session.commit()
    link = f"{s.web_base_url}/reset-password?token={token}"
    await sender.send(
        EmailMessage(
            to=user.email,
            subject="Reset your Lanewise password",
            text=(
                f"Hi {user.name.split()[0]},\n\nUse this link to choose a new password. "
                f"It expires in {s.password_reset_ttl_minutes} minutes.\n\n{link}\n\n"
                "If you didn't ask for this, you can ignore this email."
            ),
            link=link,
            action_label="Choose a new password",
        )
    )


async def reset_password(
    session: AsyncSession, token: str, password: str, client: ClientInfo
) -> None:
    record = await session.scalar(
        select(PasswordResetToken).where(PasswordResetToken.token_hash == hash_token(token))
    )
    if record is None or record.used_at is not None or _aware(record.expires_at) <= utcnow():
        raise DomainError("This reset link has expired or was already used. Request a new one.")
    user = await session.get(User, record.user_id)
    if user is None or not user.is_active:
        raise DomainError("This reset link is no longer valid.")
    user.password_hash = hash_password(password)
    record.used_at = utcnow()
    # A password change signs the account out everywhere.
    await session.execute(
        update(AuthSession)
        .where(AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None))
        .values(revoked_at=utcnow())
    )
    await _record(session, "password_reset", user_id=user.id, client=client)
    await session.commit()


# ---------------------------------------------------------------- invitations


async def _valid_invitation(session: AsyncSession, token: str) -> Invitation:
    inv = await session.scalar(select(Invitation).where(Invitation.token_hash == hash_token(token)))
    if (
        inv is None
        or inv.accepted_at is not None
        or inv.revoked_at is not None
        or _aware(inv.expires_at) <= utcnow()
    ):
        raise NotFound("This invitation has expired or was already used. Ask for a new one.")
    return inv


async def invite(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    actor_id: uuid.UUID,
    email: str,
    role: Role,
    sender: EmailSender,
    client: ClientInfo,
) -> Invitation:
    s = get_settings()
    if role == Role.OWNER:
        raise Forbidden("Invite people as Admin or below. Ownership transfer comes later.")
    email = normalize_email(email)
    existing = await _user_by_email(session, email)
    if existing and await _membership(session, existing.id, tenant_id):
        raise Conflict(f"{email} is already a member of this workspace")
    # One open invitation per email: re-inviting replaces the old link.
    await session.execute(
        update(Invitation)
        .where(
            Invitation.tenant_id == tenant_id,
            Invitation.email == email,
            Invitation.accepted_at.is_(None),
            Invitation.revoked_at.is_(None),
        )
        .values(revoked_at=utcnow())
    )
    token, token_hash = new_opaque_token()
    inv = Invitation(
        tenant_id=tenant_id,
        email=email,
        role=role,
        token_hash=token_hash,
        invited_by=actor_id,
        expires_at=utcnow() + timedelta(days=s.invitation_ttl_days),
    )
    session.add(inv)
    org = await session.get(Organization, tenant_id)
    actor = await session.get(User, actor_id)
    await _record(
        session,
        "member_invited",
        tenant_id=tenant_id,
        actor_id=actor_id,
        client=client,
        email=email,
        role=role,
    )
    await session.commit()
    link = f"{s.web_base_url}/invite/{token}"
    inviter = actor.name if actor else "A teammate"
    await sender.send(
        EmailMessage(
            to=email,
            subject=f"{inviter} invited you to {org.name} on Lanewise",
            text=(
                f"You've been invited to join {org.name} on Lanewise as "
                f"{role.replace('_', ' ')}.\n\nAccept the invitation: {link}\n\n"
                f"The link expires in {s.invitation_ttl_days} days."
            ),
            link=link,
            action_label=f"Join {org.name}",
        )
    )
    return inv


async def preview_invitation(session: AsyncSession, token: str):
    inv = await _valid_invitation(session, token)
    org = await session.get(Organization, inv.tenant_id)
    inviter = await session.get(User, inv.invited_by) if inv.invited_by else None
    existing = await _user_by_email(session, inv.email)
    return inv, org, inviter, existing is not None


class SecondFactorNeeded(DomainError):
    status_code = 401
    code = "mfa_required"


async def accept_invitation(
    session: AsyncSession,
    token: str,
    password: str,
    name: str | None,
    client: ClientInfo,
    code: str | None = None,
) -> TokenOut:
    from app.modules.identity.schemas import PASSWORD_MIN

    inv = await _valid_invitation(session, token)
    user = await _user_by_email(session, inv.email)
    if user:
        # Existing account: prove it's theirs with their current password (and second factor).
        if not verify_password(user.password_hash, password) or not user.is_active:
            raise Unauthorized("Password is incorrect for this account")
        if user.two_factor_enabled:
            if not code:
                raise SecondFactorNeeded("Enter the code from your authenticator app")
            await mfa_limiter.hit(f"mfa:{user.id}")
            if not await _check_second_factor(session, user, code):
                raise Unauthorized("That code isn't right")
    else:
        if not name or not name.strip():
            raise DomainError("Enter your name")
        if len(password) < PASSWORD_MIN:
            raise DomainError(f"Password must be at least {PASSWORD_MIN} characters")
        user = User(email=inv.email, name=name.strip(), password_hash=hash_password(password))
        session.add(user)
        await session.flush()
    membership = await _membership(session, user.id, inv.tenant_id)
    if membership is None:
        membership = Membership(user_id=user.id, tenant_id=inv.tenant_id, role=inv.role)
        session.add(membership)
        await session.flush()
    inv.accepted_at = utcnow()
    user.last_login_at = utcnow()
    tokens = await _issue_tokens(session, user, membership, client)
    await _record(
        session, "invitation_accepted", tenant_id=inv.tenant_id, user_id=user.id, client=client
    )
    await session.commit()
    return tokens


async def list_invitations(session: AsyncSession, tenant_id: uuid.UUID):
    rows = await session.execute(
        select(Invitation, User.name)
        .outerjoin(User, User.id == Invitation.invited_by)
        .where(
            Invitation.tenant_id == tenant_id,
            Invitation.accepted_at.is_(None),
            Invitation.revoked_at.is_(None),
        )
        .order_by(Invitation.created_at.desc())
    )
    return list(rows)


async def revoke_invitation(
    session: AsyncSession, tenant_id: uuid.UUID, invitation_id: uuid.UUID, actor_id: uuid.UUID
) -> None:
    inv = await session.scalar(
        select(Invitation).where(Invitation.id == invitation_id, Invitation.tenant_id == tenant_id)
    )
    if inv is None or inv.accepted_at is not None:
        raise NotFound("Invitation not found")
    inv.revoked_at = utcnow()
    await _record(
        session, "invitation_revoked", tenant_id=tenant_id, actor_id=actor_id, email=inv.email
    )
    await session.commit()


# ---------------------------------------------------------------- organization & members


async def organization_detail(session: AsyncSession, tenant_id: uuid.UUID):
    org = await session.get(Organization, tenant_id)
    if org is None:
        raise NotFound("Workspace not found")
    members = await session.scalar(
        select(func.count()).select_from(Membership).where(Membership.tenant_id == tenant_id)
    )
    pending = len(await list_invitations(session, tenant_id))
    return org, int(members or 0), pending


async def rename_organization(
    session: AsyncSession, tenant_id: uuid.UUID, name: str, actor_id: uuid.UUID
) -> Organization:
    org = await session.get(Organization, tenant_id)
    if org is None:
        raise NotFound("Workspace not found")
    org.name = name.strip()
    await _record(
        session, "organization_renamed", tenant_id=tenant_id, actor_id=actor_id, name=name
    )
    await session.commit()
    return org


async def list_members(session: AsyncSession, tenant_id: uuid.UUID):
    last_active = (
        select(AuthSession.user_id, func.max(AuthSession.last_used_at).label("last_active"))
        .where(AuthSession.tenant_id == tenant_id)
        .group_by(AuthSession.user_id)
        .subquery()
    )
    rows = await session.execute(
        select(Membership, User, last_active.c.last_active)
        .join(User, User.id == Membership.user_id)
        .outerjoin(last_active, last_active.c.user_id == Membership.user_id)
        .where(Membership.tenant_id == tenant_id)
        .order_by(Membership.created_at)
    )
    return list(rows)


async def _target_membership(
    session: AsyncSession, tenant_id: uuid.UUID, user_id: uuid.UUID, actor_id: uuid.UUID
) -> Membership:
    if user_id == actor_id:
        raise Forbidden("You can't change your own access")
    m = await _membership(session, user_id, tenant_id)
    if m is None:
        raise NotFound("Member not found")
    if m.role == Role.OWNER:
        raise Forbidden("The workspace owner can't be changed here")
    return m


async def change_role(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    user_id: uuid.UUID,
    role: Role,
    actor_id: uuid.UUID,
) -> None:
    if role == Role.OWNER:
        raise Forbidden("Ownership transfer comes later")
    m = await _target_membership(session, tenant_id, user_id, actor_id)
    previous = m.role
    m.role = role
    await _record(
        session,
        "role_changed",
        tenant_id=tenant_id,
        user_id=user_id,
        actor_id=actor_id,
        before=previous,
        after=role,
    )
    await session.commit()


async def remove_member(
    session: AsyncSession, tenant_id: uuid.UUID, user_id: uuid.UUID, actor_id: uuid.UUID
) -> None:
    m = await _target_membership(session, tenant_id, user_id, actor_id)
    await session.delete(m)
    await session.execute(
        update(AuthSession)
        .where(
            AuthSession.user_id == user_id,
            AuthSession.tenant_id == tenant_id,
            AuthSession.revoked_at.is_(None),
        )
        .values(revoked_at=utcnow())
    )
    await _record(
        session, "member_removed", tenant_id=tenant_id, user_id=user_id, actor_id=actor_id
    )
    await session.commit()


# ---------------------------------------------------------------- sessions & audit


async def list_sessions(session: AsyncSession, user_id: uuid.UUID, tenant_id: uuid.UUID):
    return list(
        await session.scalars(
            select(AuthSession)
            .where(
                AuthSession.user_id == user_id,
                AuthSession.tenant_id == tenant_id,
                AuthSession.revoked_at.is_(None),
                AuthSession.expires_at > utcnow(),
            )
            .order_by(AuthSession.last_used_at.desc())
        )
    )


async def revoke_sessions(
    session: AsyncSession,
    user_id: uuid.UUID,
    tenant_id: uuid.UUID,
    *,
    session_id: uuid.UUID | None = None,
    except_id: uuid.UUID | None = None,
) -> int:
    stmt = (
        update(AuthSession)
        .where(
            AuthSession.user_id == user_id,
            AuthSession.tenant_id == tenant_id,
            AuthSession.revoked_at.is_(None),
        )
        .values(revoked_at=utcnow())
    )
    if session_id:
        stmt = stmt.where(AuthSession.id == session_id)
    if except_id:
        stmt = stmt.where(AuthSession.id != except_id)
    result = await session.execute(stmt)
    await _record(
        session, "sessions_revoked", tenant_id=tenant_id, user_id=user_id, count=result.rowcount
    )
    await session.commit()
    return result.rowcount


async def list_events(session: AsyncSession, tenant_id: uuid.UUID, limit: int = 20):
    events = list(
        await session.scalars(
            select(AuthEvent)
            .where(AuthEvent.tenant_id == tenant_id)
            .order_by(AuthEvent.created_at.desc())
            .limit(limit)
        )
    )
    ids = {e.user_id for e in events if e.user_id} | {e.actor_id for e in events if e.actor_id}
    names = (
        dict((await session.execute(select(User.id, User.name).where(User.id.in_(ids)))).all())
        if ids
        else {}
    )
    return events, names


# ---------------------------------------------------------------- two-factor authentication


class TwoFactorError(DomainError):
    status_code = 400
    code = "two_factor_invalid"


async def _check_second_factor(session: AsyncSession, user: User, code: str) -> bool:
    """Accept a current TOTP code (each code works once) or an unused recovery code."""
    if not user.totp_secret_enc:
        return False
    if mfa.looks_like_recovery_code(code):
        record = await session.scalar(
            select(RecoveryCode).where(
                RecoveryCode.user_id == user.id,
                RecoveryCode.code_hash == mfa.hash_recovery_code(code),
                RecoveryCode.used_at.is_(None),
            )
        )
        if record is None:
            return False
        record.used_at = utcnow()
        return True
    step = mfa.verify_totp(mfa.decrypt_secret(user.totp_secret_enc), code, user.totp_last_step)
    if step is None:
        return False
    user.totp_last_step = step
    return True


async def _replace_recovery_codes(session: AsyncSession, user_id: uuid.UUID) -> list[str]:
    await session.execute(delete(RecoveryCode).where(RecoveryCode.user_id == user_id))
    codes = mfa.new_recovery_codes()
    session.add_all(
        RecoveryCode(user_id=user_id, code_hash=mfa.hash_recovery_code(c)) for c in codes
    )
    return codes


async def recovery_codes_remaining(session: AsyncSession, user_id: uuid.UUID) -> int:
    count = await session.scalar(
        select(func.count())
        .select_from(RecoveryCode)
        .where(RecoveryCode.user_id == user_id, RecoveryCode.used_at.is_(None))
    )
    return int(count or 0)


async def start_two_factor_setup(session: AsyncSession, user_id: uuid.UUID) -> tuple[str, str]:
    """New secret, kept as 'pending' until the person proves their app works. Returns
    (secret, otpauth URI) for the QR code."""
    user = await session.get(User, user_id)
    if user is None:
        raise Unauthorized("Not signed in")
    if user.two_factor_enabled:
        raise Conflict("Two-factor authentication is already on")
    secret = mfa.new_secret()
    user.totp_pending_secret_enc = mfa.encrypt_secret(secret)
    await session.commit()
    return secret, mfa.otpauth_uri(secret, user.email)


async def enable_two_factor(
    session: AsyncSession,
    user_id: uuid.UUID,
    tenant_id: uuid.UUID,
    code: str,
    client: ClientInfo,
) -> list[str]:
    user = await session.get(User, user_id)
    if user is None or not user.totp_pending_secret_enc:
        raise TwoFactorError("Start setup again: no pending authenticator was found")
    step = mfa.verify_totp(mfa.decrypt_secret(user.totp_pending_secret_enc), code)
    if step is None:
        raise TwoFactorError("That code isn't right. Check the time on your phone and try again.")
    user.totp_secret_enc = user.totp_pending_secret_enc
    user.totp_pending_secret_enc = None
    user.totp_enabled_at = utcnow()
    user.totp_last_step = step
    codes = await _replace_recovery_codes(session, user.id)
    await _record(
        session, "two_factor_enabled", tenant_id=tenant_id, user_id=user.id, client=client
    )
    await session.commit()
    return codes


async def _workspaces_requiring_two_factor(session: AsyncSession, user_id: uuid.UUID) -> list[str]:
    rows = await session.scalars(
        select(Organization.name)
        .join(Membership, Membership.tenant_id == Organization.id)
        .where(Membership.user_id == user_id, Organization.require_two_factor.is_(True))
    )
    return list(rows)


async def disable_two_factor(
    session: AsyncSession,
    user_id: uuid.UUID,
    tenant_id: uuid.UUID,
    password: str,
    code: str,
    client: ClientInfo,
) -> None:
    user = await session.get(User, user_id)
    if user is None or not user.two_factor_enabled:
        raise TwoFactorError("Two-factor authentication is not on")
    required_by = await _workspaces_requiring_two_factor(session, user_id)
    if required_by:
        raise Forbidden(f"{', '.join(required_by)} requires two-factor authentication")
    if not verify_password(user.password_hash, password):
        raise Unauthorized("Password is incorrect")
    if not await _check_second_factor(session, user, code):
        raise TwoFactorError("That code isn't right")
    user.totp_secret_enc = None
    user.totp_pending_secret_enc = None
    user.totp_enabled_at = None
    user.totp_last_step = None
    await session.execute(delete(RecoveryCode).where(RecoveryCode.user_id == user_id))
    await _record(
        session, "two_factor_disabled", tenant_id=tenant_id, user_id=user.id, client=client
    )
    await session.commit()


async def regenerate_recovery_codes(
    session: AsyncSession, user_id: uuid.UUID, tenant_id: uuid.UUID, code: str, client: ClientInfo
) -> list[str]:
    user = await session.get(User, user_id)
    if user is None or not user.two_factor_enabled:
        raise TwoFactorError("Two-factor authentication is not on")
    if not await _check_second_factor(session, user, code):
        raise TwoFactorError("That code isn't right")
    codes = await _replace_recovery_codes(session, user.id)
    await _record(
        session, "recovery_codes_regenerated", tenant_id=tenant_id, user_id=user.id, client=client
    )
    await session.commit()
    return codes


async def set_require_portal_two_factor(
    session: AsyncSession, tenant_id: uuid.UUID, required: bool, actor_id: uuid.UUID
) -> Organization:
    """Customer portal users without two-step verification are sent to set it up before they
    can see anything (they keep their accounts)."""
    org = await session.get(Organization, tenant_id)
    if org is None:
        raise NotFound("Workspace not found")
    org.require_portal_two_factor = required
    await _record(
        session,
        "portal_two_factor_policy_changed",
        tenant_id=tenant_id,
        actor_id=actor_id,
        required="yes" if required else "no",
    )
    await session.commit()
    return org


async def set_require_two_factor(
    session: AsyncSession, tenant_id: uuid.UUID, required: bool, actor_id: uuid.UUID
) -> Organization:
    org = await session.get(Organization, tenant_id)
    actor = await session.get(User, actor_id)
    if org is None or actor is None:
        raise NotFound("Workspace not found")
    if required and not actor.two_factor_enabled:
        # Otherwise the admin would lock themselves out of the workspace they just secured.
        raise Forbidden("Turn on two-factor authentication for your own account first")
    org.require_two_factor = required
    await _record(
        session,
        "two_factor_policy_changed",
        tenant_id=tenant_id,
        actor_id=actor_id,
        required="yes" if required else "no",
    )
    await session.commit()
    return org
