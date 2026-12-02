"""Share links for one shipment's ETA page (/track/<token>), readable without signing in.

The token is the company id and shipment id, signed with an HMAC (SHA-256, truncated to 128
bits) keyed from JWT_SECRET, the app's signing secret. It can't be guessed or altered, and it
names the company, so the public endpoint can open the right database without any lookup table.
Rotating JWT_SECRET invalidates every shared link.
"""

import base64
import hashlib
import hmac
import re
import uuid

from app.core.config import get_settings

_PURPOSE = b"lanewise/public-tracking/v1"
_SIG_BYTES = 16
_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{40,80}")


def _key() -> bytes:
    # A key derived for this purpose only, so a share token can never pass as anything else.
    return hmac.new(get_settings().jwt_secret.encode(), _PURPOSE, hashlib.sha256).digest()


def _sign(payload: bytes) -> bytes:
    return hmac.new(_key(), payload, hashlib.sha256).digest()[:_SIG_BYTES]


def share_token(tenant_id: uuid.UUID, shipment_id: uuid.UUID) -> str:
    payload = tenant_id.bytes + shipment_id.bytes
    return base64.urlsafe_b64encode(payload + _sign(payload)).rstrip(b"=").decode()


def read_share_token(token: str) -> tuple[uuid.UUID, uuid.UUID] | None:
    """(company id, shipment id) for a valid token; None if malformed or tampered with."""
    if not _TOKEN_RE.fullmatch(token):
        return None
    try:
        raw = base64.urlsafe_b64decode(token + "=" * (-len(token) % 4))
    except (ValueError, TypeError):
        return None
    if len(raw) != 32 + _SIG_BYTES:
        return None
    payload, sig = raw[:32], raw[32:]
    if not hmac.compare_digest(sig, _sign(payload)):
        return None
    return uuid.UUID(bytes=payload[:16]), uuid.UUID(bytes=payload[16:])


def share_url(tenant_id: uuid.UUID, shipment_id: uuid.UUID) -> str:
    base = get_settings().web_base_url.rstrip("/")
    return f"{base}/track/{share_token(tenant_id, shipment_id)}"
