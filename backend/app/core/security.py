"""Password hashing, access tokens and opaque one-time tokens."""

import hashlib
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

from app.core.config import get_settings

_hasher = PasswordHasher()  # Argon2id with library defaults (OWASP-recommended parameters)

# Verified against when the email is unknown, so a missing account takes as long as a
# wrong password and response time doesn't reveal which emails are registered.
_DUMMY_HASH = _hasher.hash("lanewise-timing-equalizer")


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str | None, password: str) -> bool:
    try:
        return _hasher.verify(password_hash or _DUMMY_HASH, password) and password_hash is not None
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def password_needs_rehash(password_hash: str) -> bool:
    return _hasher.check_needs_rehash(password_hash)


# ---------------------------------------------------------------- opaque tokens


def new_opaque_token() -> tuple[str, str]:
    """Return (token for the client, sha256 hash to store). Only the hash is persisted."""
    token = secrets.token_urlsafe(32)
    return token, hash_token(token)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


# ---------------------------------------------------------------- access tokens


@dataclass(frozen=True)
class AccessClaims:
    user_id: uuid.UUID
    tenant_id: uuid.UUID
    role: str
    session_id: uuid.UUID


class InvalidToken(Exception):
    pass


def create_access_token(
    user_id: uuid.UUID, tenant_id: uuid.UUID, role: str, session_id: uuid.UUID
) -> tuple[str, int]:
    """Short-lived JWT. Returns (token, expires_in_seconds)."""
    s = get_settings()
    now = datetime.now(UTC)
    ttl = timedelta(minutes=s.access_token_ttl_minutes)
    payload = {
        "iss": s.jwt_issuer,
        "aud": s.jwt_audience,
        "sub": str(user_id),
        "org": str(tenant_id),
        "role": role,
        "sid": str(session_id),
        "iat": now,
        "exp": now + ttl,
        "jti": uuid.uuid4().hex,
    }
    return jwt.encode(payload, s.jwt_secret, algorithm="HS256"), int(ttl.total_seconds())


def decode_access_token(token: str) -> AccessClaims:
    s = get_settings()
    try:
        data = jwt.decode(
            token,
            s.jwt_secret,
            algorithms=["HS256"],
            audience=s.jwt_audience,
            issuer=s.jwt_issuer,
            options={"require": ["exp", "sub", "org", "sid", "role"]},
        )
        return AccessClaims(
            user_id=uuid.UUID(data["sub"]),
            tenant_id=uuid.UUID(data["org"]),
            role=data["role"],
            session_id=uuid.UUID(data["sid"]),
        )
    except (jwt.PyJWTError, ValueError, KeyError) as exc:
        raise InvalidToken(str(exc)) from exc


# ---------------------------------------------------------------- two-factor challenge

MFA_CHALLENGE_MINUTES = 5


def create_mfa_token(user_id: uuid.UUID, tenant_id: uuid.UUID) -> str:
    """Proves the password step passed. Only exchangeable for a session together with a valid
    second-factor code at /v1/auth/login/verify; it grants no API access by itself."""
    s = get_settings()
    now = datetime.now(UTC)
    payload = {
        "iss": s.jwt_issuer,
        "aud": f"{s.jwt_audience}:mfa",
        "sub": str(user_id),
        "org": str(tenant_id),
        "iat": now,
        "exp": now + timedelta(minutes=MFA_CHALLENGE_MINUTES),
    }
    return jwt.encode(payload, s.jwt_secret, algorithm="HS256")


def decode_mfa_token(token: str) -> tuple[uuid.UUID, uuid.UUID]:
    s = get_settings()
    try:
        data = jwt.decode(
            token,
            s.jwt_secret,
            algorithms=["HS256"],
            audience=f"{s.jwt_audience}:mfa",
            issuer=s.jwt_issuer,
            options={"require": ["exp", "sub", "org"]},
        )
        return uuid.UUID(data["sub"]), uuid.UUID(data["org"])
    except (jwt.PyJWTError, ValueError, KeyError) as exc:
        raise InvalidToken(str(exc)) from exc
