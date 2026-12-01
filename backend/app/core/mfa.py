"""Two-factor authentication primitives: TOTP (RFC 6238), secret encryption, recovery codes.

TOTP: HMAC-SHA1, 30-second steps, 6 digits, accepted one step either side for clock drift.
Works with Google Authenticator, Microsoft Authenticator, 1Password, Authy, Bitwarden.
Secrets are stored encrypted with AES-256-GCM under MFA_ENCRYPTION_KEY, never in plain text.
"""

import base64
import hashlib
import hmac
import secrets
import struct
import time
from urllib.parse import quote, urlencode

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.core.config import get_settings

STEP_SECONDS = 30
DIGITS = 6
DRIFT_STEPS = 1
ISSUER = "Lanewise"


# ---------------------------------------------------------------- TOTP


def new_secret() -> str:
    """160-bit random secret, base32 without padding (what authenticator apps expect)."""
    return base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")


def _key(secret_b32: str) -> bytes:
    padded = secret_b32.upper() + "=" * (-len(secret_b32) % 8)
    return base64.b32decode(padded)


def current_step(now: float | None = None) -> int:
    return int((time.time() if now is None else now) // STEP_SECONDS)


def code_at(secret_b32: str, step: int) -> str:
    digest = hmac.new(_key(secret_b32), struct.pack(">Q", step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return str(value % 10**DIGITS).zfill(DIGITS)


def verify_totp(
    secret_b32: str, code: str, last_used_step: int | None = None, now: float | None = None
) -> int | None:
    """Return the matching time step, or None. Codes at or before `last_used_step` are
    rejected, so a code that was just used (or observed) can't be replayed."""
    code = "".join(ch for ch in code if ch.isdigit())
    if len(code) != DIGITS:
        return None
    step = current_step(now)
    for candidate in range(step - DRIFT_STEPS, step + DRIFT_STEPS + 1):
        if last_used_step is not None and candidate <= last_used_step:
            continue
        if hmac.compare_digest(code_at(secret_b32, candidate), code):
            return candidate
    return None


def otpauth_uri(secret_b32: str, account: str) -> str:
    label = quote(f"{ISSUER}:{account}")
    query = urlencode(
        {"secret": secret_b32, "issuer": ISSUER, "digits": DIGITS, "period": STEP_SECONDS}
    )
    return f"otpauth://totp/{label}?{query}"


# ---------------------------------------------------------------- encryption at rest


def _aes() -> AESGCM:
    s = get_settings()
    if s.mfa_encryption_key:
        key = base64.urlsafe_b64decode(
            s.mfa_encryption_key + "=" * (-len(s.mfa_encryption_key) % 4)
        )
    else:  # local/test only (config refuses to start elsewhere without a key)
        key = hashlib.sha256(b"lanewise-mfa:" + s.jwt_secret.encode()).digest()
    if len(key) != 32:
        raise ValueError("MFA_ENCRYPTION_KEY must be 32 bytes, base64url-encoded")
    return AESGCM(key)


def encrypt_secret(secret_b32: str) -> str:
    nonce = secrets.token_bytes(12)
    sealed = _aes().encrypt(nonce, secret_b32.encode(), b"totp")
    return base64.urlsafe_b64encode(nonce + sealed).decode()


def decrypt_secret(blob: str) -> str:
    raw = base64.urlsafe_b64decode(blob)
    return _aes().decrypt(raw[:12], raw[12:], b"totp").decode()


# ---------------------------------------------------------------- recovery codes

_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"  # no 0/o, 1/l/i
RECOVERY_CODE_COUNT = 10


def new_recovery_codes() -> list[str]:
    def one() -> str:
        chars = "".join(secrets.choice(_ALPHABET) for _ in range(10))
        return f"{chars[:5]}-{chars[5:]}"

    return [one() for _ in range(RECOVERY_CODE_COUNT)]


def normalize_recovery_code(code: str) -> str:
    raw = "".join(ch for ch in code.lower() if ch.isalnum())
    return f"{raw[:5]}-{raw[5:]}" if len(raw) == 10 else raw


def hash_recovery_code(code: str) -> str:
    return hashlib.sha256(normalize_recovery_code(code).encode()).hexdigest()


def looks_like_recovery_code(code: str) -> bool:
    return len("".join(ch for ch in code if ch.isalnum())) == 10
