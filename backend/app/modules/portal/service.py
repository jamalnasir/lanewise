"""Portal accounts: invitations, password links, sign-in, sessions and access tokens."""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import jwt
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.db import utcnow
from app.core.email import EmailMessage, EmailSender
from app.core.errors import Conflict, DomainError, NotFound
from app.core.security import (
    hash_password,
    hash_token,
    new_opaque_token,
    password_needs_rehash,
    verify_password,
)
from app.modules.identity.models import Organization
from app.modules.portal.models import PortalSession, PortalToken, PortalUser
from app.modules.workspace.service import Brand

SESSION_TTL = timedelta(hours=12)
INVITE_TTL = timedelta(days=7)
RESET_TTL = timedelta(hours=2)
BAD_LOGIN = "Email or password is incorrect"


def normalize_email(email: str) -> str:
    return email.strip().lower()


def _audience() -> str:
    return f"{get_settings().jwt_audience}:portal"


# ---------------------------------------------------------------- access tokens


@dataclass(frozen=True)
class PortalClaims:
    portal_user_id: uuid.UUID
    tenant_id: uuid.UUID
    customer_id: uuid.UUID
    session_id: uuid.UUID


def create_token(u: PortalUser, session_id: uuid.UUID) -> tuple[str, int]:
    """A JWT only portal endpoints accept: its audience differs from staff tokens."""
    s = get_settings()
    now = datetime.now(UTC)
    payload = {
        "iss": s.jwt_issuer,
        "aud": _audience(),
        "sub": str(u.id),
        "org": str(u.tenant_id),
        "cus": str(u.customer_id),
        "sid": str(session_id),
        "iat": now,
        "exp": now + SESSION_TTL,
    }
    return jwt.encode(payload, s.jwt_secret, algorithm="HS256"), int(SESSION_TTL.total_seconds())


def decode_token(token: str) -> PortalClaims | None:
    s = get_settings()
    try:
        data = jwt.decode(
            token,
            s.jwt_secret,
            algorithms=["HS256"],
            audience=_audience(),
            issuer=s.jwt_issuer,
            options={"require": ["exp", "sub", "org", "cus", "sid"]},
        )
        return PortalClaims(
            portal_user_id=uuid.UUID(data["sub"]),
            tenant_id=uuid.UUID(data["org"]),
            customer_id=uuid.UUID(data["cus"]),
            session_id=uuid.UUID(data["sid"]),
        )
    except (jwt.PyJWTError, ValueError, KeyError):
        return None


async def active_user(control: AsyncSession, c: PortalClaims) -> PortalUser | None:
    """The signed-in portal user, if the session is live and their access still stands."""
    return await control.scalar(
        select(PortalUser)
        .join(PortalSession, PortalSession.portal_user_id == PortalUser.id)
        .where(
            PortalSession.id == c.session_id,
            PortalSession.revoked_at.is_(None),
            PortalSession.expires_at > utcnow(),
            PortalUser.id == c.portal_user_id,
            PortalUser.tenant_id == c.tenant_id,
            PortalUser.customer_id == c.customer_id,
            PortalUser.is_active.is_(True),
        )
    )


# ---------------------------------------------------------------- staff: who has access


async def list_users(
    control: AsyncSession, t: uuid.UUID, customer_id: uuid.UUID
) -> list[PortalUser]:
    return list(
        await control.scalars(
            select(PortalUser)
            .where(PortalUser.tenant_id == t, PortalUser.customer_id == customer_id)
            .order_by(PortalUser.is_active.desc(), PortalUser.email)
        )
    )


async def get_user(control: AsyncSession, t: uuid.UUID, portal_user_id: uuid.UUID) -> PortalUser:
    u = await control.scalar(
        select(PortalUser).where(PortalUser.tenant_id == t, PortalUser.id == portal_user_id)
    )
    if u is None:
        raise NotFound("Portal user not found")
    return u


async def _link(control: AsyncSession, u: PortalUser, purpose: str) -> str:
    """A new one-time password link; earlier unused links for the same person stop working."""
    await control.execute(
        update(PortalToken)
        .where(PortalToken.portal_user_id == u.id, PortalToken.used_at.is_(None))
        .values(used_at=utcnow())
    )
    token, token_hash = new_opaque_token()
    control.add(
        PortalToken(
            portal_user_id=u.id,
            token_hash=token_hash,
            purpose=purpose,
            expires_at=utcnow() + (INVITE_TTL if purpose == "invite" else RESET_TTL),
        )
    )
    return f"{get_settings().web_base_url.rstrip('/')}/portal/set-password/{token}"


async def invite(
    control: AsyncSession,
    sender: EmailSender,
    t: uuid.UUID,
    *,
    customer_id: uuid.UUID,
    customer_name: str,
    email: str,
    name: str,
    invited_by: str,
    brand: "Brand | None" = None,
) -> PortalUser:
    email = normalize_email(email)
    u = await control.scalar(
        select(PortalUser).where(PortalUser.tenant_id == t, PortalUser.email == email)
    )
    if u is not None and u.customer_id != customer_id:
        raise Conflict(f"{email} already has portal access for another customer")
    if u is not None and u.is_active and u.password_hash:
        raise Conflict(f"{email} already has portal access")
    if u is None:
        u = PortalUser(tenant_id=t, customer_id=customer_id, email=email)
        control.add(u)
    elif not u.is_active:
        u.password_hash = ""  # access given back: only through the new link
    u.name = name.strip() or u.name
    u.is_active = True
    u.invited_by = invited_by
    await control.flush()
    link = await _link(control, u, "invite")
    org = await control.get(Organization, t)
    await control.commit()
    company = (brand.name if brand else "") or (org.name if org else "Your logistics provider")
    await sender.send(
        EmailMessage(
            to=email,
            from_name=company,
            reply_to=brand.email if brand else "",
            subject=f"{company} gave you access to your shipments and stock",
            text=(
                f"{invited_by} at {company} invited you to their customer portal, where you can "
                f"see {customer_name}'s stock, orders and shipments.\n\n"
                f"Set your password: {link}\n\nThe link expires in {INVITE_TTL.days} days."
            ),
            link=link,
            action_label="Set your password",
        )
    )
    return u


async def send_reset(
    control: AsyncSession,
    sender: EmailSender,
    slug: str,
    email: str,
    *,
    company: str = "",
    reply_to: str = "",
) -> None:
    """Emails a password link if the address has portal access here; says nothing otherwise."""
    org = await control.scalar(select(Organization).where(Organization.slug == slug))
    if org is None:
        return
    u = await control.scalar(
        select(PortalUser).where(
            PortalUser.tenant_id == org.id,
            PortalUser.email == normalize_email(email),
            PortalUser.is_active.is_(True),
        )
    )
    if u is None:
        return
    link = await _link(control, u, "reset" if u.password_hash else "invite")
    await control.commit()
    await sender.send(
        EmailMessage(
            to=u.email,
            from_name=company or org.name,
            reply_to=reply_to,
            subject=f"Set a new password for {company or org.name}'s customer portal",
            text=f"Set a new password: {link}\n\nIf you didn't ask for this, ignore this email.",
            link=link,
            action_label="Set a new password",
        )
    )


async def revoke(control: AsyncSession, u: PortalUser) -> None:
    """Removes access: signs them out everywhere and stops their links from working."""
    u.is_active = False
    now = utcnow()
    await control.execute(
        update(PortalSession)
        .where(PortalSession.portal_user_id == u.id, PortalSession.revoked_at.is_(None))
        .values(revoked_at=now)
    )
    await control.execute(
        update(PortalToken)
        .where(PortalToken.portal_user_id == u.id, PortalToken.used_at.is_(None))
        .values(used_at=now)
    )
    await control.commit()


# ---------------------------------------------------------------- portal users: signing in


@dataclass
class SignedIn:
    user: PortalUser
    org: Organization
    token: str
    expires_in: int


async def _start_session(
    control: AsyncSession, u: PortalUser, org: Organization, ip: str, agent: str
) -> SignedIn:
    sess = PortalSession(
        portal_user_id=u.id, expires_at=utcnow() + SESSION_TTL, ip=ip[:64], user_agent=agent[:300]
    )
    control.add(sess)
    u.last_login_at = utcnow()
    await control.flush()
    token, ttl = create_token(u, sess.id)
    await control.commit()
    return SignedIn(user=u, org=org, token=token, expires_in=ttl)


async def login(
    control: AsyncSession, slug: str, email: str, password: str, ip: str, agent: str
) -> SignedIn:
    org = await control.scalar(select(Organization).where(Organization.slug == slug))
    u = None
    if org is not None:
        u = await control.scalar(
            select(PortalUser).where(
                PortalUser.tenant_id == org.id, PortalUser.email == normalize_email(email)
            )
        )
    # Always check a hash, so a wrong email takes as long as a wrong password.
    ok = verify_password(u.password_hash if u and u.password_hash else None, password)
    if not ok or u is None or not u.is_active or org is None:
        raise DomainError(BAD_LOGIN)
    if password_needs_rehash(u.password_hash):
        u.password_hash = hash_password(password)
    return await _start_session(control, u, org, ip, agent)


async def demo_login(control: AsyncSession, slug: str, email: str, ip: str, agent: str) -> SignedIn:
    """Local demo only (the API checks): sign in to a seeded demo portal account."""
    from app.modules.identity.demo import DEMO_PORTAL_EMAILS, DEMO_TENANT_ID

    email = normalize_email(email)
    org = await control.scalar(select(Organization).where(Organization.slug == slug))
    u = None
    if org is not None and org.id == DEMO_TENANT_ID and email in DEMO_PORTAL_EMAILS:
        u = await control.scalar(
            select(PortalUser).where(
                PortalUser.tenant_id == org.id,
                PortalUser.email == email,
                PortalUser.is_active.is_(True),
            )
        )
    if u is None or org is None:
        raise NotFound("No demo portal account with that email. Run the seed script.")
    return await _start_session(control, u, org, ip, agent)


async def preview_link(control: AsyncSession, token: str) -> tuple[PortalUser, Organization, str]:
    t = await control.scalar(
        select(PortalToken).where(
            PortalToken.token_hash == hash_token(token),
            PortalToken.used_at.is_(None),
            PortalToken.expires_at > utcnow(),
        )
    )
    u = await control.get(PortalUser, t.portal_user_id) if t else None
    if t is None or u is None or not u.is_active:
        raise NotFound("This link has expired or was already used. Ask for a new one.")
    org = await control.get(Organization, u.tenant_id)
    return u, org, t.purpose


async def set_password(
    control: AsyncSession, token: str, password: str, name: str | None, ip: str, agent: str
) -> SignedIn:
    u, org, _ = await preview_link(control, token)
    await control.execute(
        update(PortalToken)
        .where(PortalToken.token_hash == hash_token(token))
        .values(used_at=utcnow())
    )
    # A new password ends every other session.
    await control.execute(
        update(PortalSession)
        .where(PortalSession.portal_user_id == u.id, PortalSession.revoked_at.is_(None))
        .values(revoked_at=utcnow())
    )
    u.password_hash = hash_password(password)
    if name and name.strip():
        u.name = name.strip()[:160]
    return await _start_session(control, u, org, ip, agent)


async def logout(control: AsyncSession, session_id: uuid.UUID) -> None:
    await control.execute(
        update(PortalSession)
        .where(PortalSession.id == session_id, PortalSession.revoked_at.is_(None))
        .values(revoked_at=utcnow())
    )
    await control.commit()
