"""Checking that a webhook really came from Lanewise.

    event = lanewise.webhooks.construct_event(raw_body, request.headers["Lanewise-Signature"], secret)

Lanewise-Signature is `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`, keyed with
the endpoint's secret from Settings › Developers. Always check the raw bytes, before parsing.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import time
from typing import Any

from ._errors import LanewiseError

DEFAULT_TOLERANCE = 300  # seconds


class SignatureVerificationError(LanewiseError):
    """The signature is missing, malformed, too old or doesn't match."""


def verify(
    secret: str, header: str, raw_body: bytes | str, tolerance: int = DEFAULT_TOLERANCE
) -> bool:
    if isinstance(raw_body, str):
        raw_body = raw_body.encode()
    parts = dict(p.split("=", 1) for p in (header or "").split(",") if "=" in p)
    t, sig = parts.get("t", ""), parts.get("v1", "")
    if not t.isdigit() or not sig or abs(time.time() - int(t)) > tolerance:
        return False
    expected = hmac.new(secret.encode(), f"{t}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, sig)


def construct_event(
    raw_body: bytes | str, header: str, secret: str, tolerance: int = DEFAULT_TOLERANCE
) -> dict[str, Any]:
    """The event as a dict, after checking its signature; raises SignatureVerificationError."""
    if not verify(secret, header, raw_body, tolerance):
        raise SignatureVerificationError("Webhook signature didn't match, or is older than allowed")
    return json.loads(raw_body)
