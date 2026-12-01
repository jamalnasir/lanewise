"""Application-level encryption for secrets stored in databases (AES-256-GCM).

Used for two-factor secrets (control database) and carrier API credentials (company
databases). Each use passes its own `purpose`, bound into the ciphertext as associated data,
so a value encrypted for one purpose can't be decrypted as another.

Key: ENCRYPTION_KEY (32 random bytes, base64url). The old name MFA_ENCRYPTION_KEY still works.
In AWS this key comes from Secrets Manager; rotating it means re-encrypting stored values.
"""

import base64
import hashlib
import json
import secrets
from typing import Any

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.core.config import get_settings


def _aes() -> AESGCM:
    s = get_settings()
    if s.encryption_key:
        raw = s.encryption_key
        key = base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4))
    else:  # local/test only (config refuses to start elsewhere without a key)
        key = hashlib.sha256(b"lanewise-mfa:" + s.jwt_secret.encode()).digest()
    if len(key) != 32:
        raise ValueError("ENCRYPTION_KEY must be 32 bytes, base64url-encoded")
    return AESGCM(key)


def seal(plaintext: str, purpose: str) -> str:
    nonce = secrets.token_bytes(12)
    sealed = _aes().encrypt(nonce, plaintext.encode(), purpose.encode())
    return base64.urlsafe_b64encode(nonce + sealed).decode()


def unseal(blob: str, purpose: str) -> str:
    raw = base64.urlsafe_b64decode(blob)
    return _aes().decrypt(raw[:12], raw[12:], purpose.encode()).decode()


def seal_json(value: dict[str, Any], purpose: str) -> str:
    return seal(json.dumps(value, separators=(",", ":")), purpose)


def unseal_json(blob: str, purpose: str) -> dict[str, Any]:
    return json.loads(unseal(blob, purpose))
