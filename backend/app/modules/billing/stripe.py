"""The small part of the Stripe API Lanewise uses: Checkout sessions for adding credit, and
webhook signature checks. Card details never touch Lanewise; Stripe's hosted page takes them.
"""

import hashlib
import hmac
import time
from decimal import Decimal
from typing import Any
from urllib.parse import urlencode

import httpx

from app.core.config import get_settings
from app.core.errors import DomainError

API = "https://api.stripe.com/v1"
TOLERANCE_SECONDS = 300

# Replaced in tests with a client on httpx.MockTransport.
HTTP: httpx.AsyncClient | None = None


class StripeError(DomainError):
    status_code = 502
    code = "stripe_error"


def configured() -> bool:
    return get_settings().stripe_secret.startswith(("sk_", "rk_"))


def test_mode() -> bool:
    return get_settings().stripe_secret.startswith(("sk_test_", "rk_test_"))


def _form(data: dict[str, Any], prefix: str = "") -> list[tuple[str, str]]:
    """Stripe's nested form encoding: a[b][0][c]=v."""
    out: list[tuple[str, str]] = []
    for k, v in data.items():
        key = f"{prefix}[{k}]" if prefix else str(k)
        if isinstance(v, dict):
            out += _form(v, key)
        elif isinstance(v, list):
            for i, item in enumerate(v):
                if isinstance(item, dict):
                    out += _form(item, f"{key}[{i}]")
                else:
                    out.append((f"{key}[{i}]", str(item)))
        elif isinstance(v, bool):
            out.append((key, "true" if v else "false"))
        elif v is not None:
            out.append((key, str(v)))
    return out


async def _call(method: str, path: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
    if not configured():
        raise DomainError("Adding credit isn't set up yet: Stripe keys are missing on the server")
    client = HTTP or httpx.AsyncClient(timeout=20)
    try:
        res = await client.request(
            method,
            f"{API}{path}",
            content=urlencode(_form(data)) if data and method == "POST" else None,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            params=_form(data) if data and method == "GET" else None,
            auth=(get_settings().stripe_secret, ""),
        )
    except httpx.HTTPError as exc:
        raise StripeError("Couldn't reach Stripe. Try again in a moment.") from exc
    finally:
        if HTTP is None:
            await client.aclose()
    body = res.json() if res.content else {}
    if res.status_code >= 400:
        message = (body.get("error") or {}).get("message") or f"Stripe error {res.status_code}"
        raise StripeError(f"Stripe: {message}")
    return body


def cents(amount: Decimal) -> int:
    return int((amount * 100).quantize(Decimal("1")))


async def create_checkout(
    *,
    amount: Decimal,
    tenant_id: str,
    user_id: str,
    email: str,
    company: str,
    success_url: str,
    cancel_url: str,
) -> dict[str, Any]:
    currency = get_settings().stripe_currency.lower()
    return await _call(
        "POST",
        "/checkout/sessions",
        {
            "mode": "payment",
            "success_url": success_url,
            "cancel_url": cancel_url,
            "client_reference_id": tenant_id,
            "customer_email": email or None,
            "line_items": [
                {
                    "quantity": 1,
                    "price_data": {
                        "currency": currency,
                        "unit_amount": cents(amount),
                        "product_data": {
                            "name": "Lanewise credit",
                            "description": f"Prepaid credit for {company or 'your company'}",
                        },
                    },
                }
            ],
            "metadata": {"tenant_id": tenant_id, "user_id": user_id, "purpose": "lanewise_credit"},
            "payment_intent_data": {"description": f"Lanewise credit · {company}"[:300]},
            "invoice_creation": {"enabled": True},
            # Credit is kept in US dollars: don't offer to pay in another currency.
            "adaptive_pricing": {"enabled": False},
        },
    )


async def get_checkout(session_id: str) -> dict[str, Any]:
    return await _call("GET", f"/checkout/sessions/{session_id}", {"expand": ["invoice"]})


def verify_webhook(payload: bytes, header: str, now: float | None = None) -> None:
    """Raises DomainError unless `header` is Stripe's signature of `payload`."""
    secret = get_settings().stripe_webhook_secret
    if not secret:
        raise DomainError("Stripe webhooks aren't set up on this server")
    parts: dict[str, list[str]] = {}
    for item in header.split(","):
        k, _, v = item.strip().partition("=")
        parts.setdefault(k, []).append(v)
    try:
        ts = int(parts["t"][0])
    except (KeyError, ValueError) as exc:
        raise DomainError("Bad Stripe signature") from exc
    if abs((now or time.time()) - ts) > TOLERANCE_SECONDS:
        raise DomainError("Stripe signature is too old")
    expected = hmac.new(secret.encode(), f"{ts}.".encode() + payload, hashlib.sha256).hexdigest()
    if not any(hmac.compare_digest(expected, sig) for sig in parts.get("v1", [])):
        raise DomainError("Bad Stripe signature")


def sign(payload: bytes, secret: str, ts: int) -> str:
    """What Stripe sends in the Stripe-Signature header (used by tests)."""
    sig = hmac.new(secret.encode(), f"{ts}.".encode() + payload, hashlib.sha256).hexdigest()
    return f"t={ts},v1={sig}"
