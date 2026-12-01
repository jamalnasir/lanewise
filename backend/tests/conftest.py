"""Test harness: a control database plus one SQLite file per company, in a temp folder.

Signing up through the API provisions the company database with the real tenant migrations,
so these tests also cover provisioning and the migration tree.
"""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.config import get_settings
from app.core.db import configure_control, control_engine, reset_engines
from app.core.email import get_dev_mailbox
from app.core.ratelimit import login_limiter, mfa_limiter, reset_limiter
from app.models import ControlBase
from app.modules.identity.provisioning import forget_cached

PASSWORD = "correct-horse-battery"


@pytest.fixture(autouse=True)
async def databases(tmp_path, monkeypatch) -> AsyncIterator[None]:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("MAIL_HOST", "")  # keep emails in memory, never hit a local SMTP server
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{tmp_path.as_posix()}/control.db")
    monkeypatch.setenv(
        "TENANT_DATABASE_URL", f"sqlite+aiosqlite:///{tmp_path.as_posix()}/tenants/{{db}}.db"
    )
    get_settings.cache_clear()
    await reset_engines()
    forget_cached()
    login_limiter.reset()
    reset_limiter.reset()
    mfa_limiter.reset()
    get_dev_mailbox().messages.clear()
    configure_control()
    async with control_engine().begin() as conn:
        await conn.run_sync(ControlBase.metadata.create_all)
    yield
    await reset_engines()
    get_settings.cache_clear()


def _app():
    from app.entrypoints.api import create_app

    return create_app()


@pytest.fixture
async def anon() -> AsyncIterator[AsyncClient]:
    """Client with no credentials."""
    async with AsyncClient(transport=ASGITransport(app=_app()), base_url="http://test") as c:
        yield c


async def signup(c: AsyncClient, email: str, company: str, name: str = "Test Owner") -> dict:
    resp = await c.post(
        "/v1/auth/signup",
        json={"name": name, "email": email, "password": PASSWORD, "company_name": company},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


async def _authed(email: str, company: str) -> AsyncClient:
    c = AsyncClient(transport=ASGITransport(app=_app()), base_url="http://test")
    tokens = await signup(c, email, company)
    c.headers["Authorization"] = f"Bearer {tokens['access_token']}"
    c.tokens = tokens  # type: ignore[attr-defined]
    return c


@pytest.fixture
async def client() -> AsyncIterator[AsyncClient]:
    """Signed in as the owner of company A."""
    c = await _authed("owner@a.example.com", "Company A")
    yield c
    await c.aclose()


@pytest.fixture
async def other_client() -> AsyncIterator[AsyncClient]:
    """Signed in as the owner of company B (a separate database)."""
    c = await _authed("owner@b.example.com", "Company B")
    yield c
    await c.aclose()


@pytest.fixture
async def customer_id(client: AsyncClient) -> str:
    resp = await client.post(
        "/v1/customers",
        json={
            "name": "Test Retail",
            "tier": "enterprise",
            "contacts": [{"name": "Jo Tester", "is_primary": True}],
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


def shipment_payload(customer_id: str, **overrides) -> dict:
    start = datetime(2026, 12, 2, 8, 0, tzinfo=UTC)
    body = {
        "customer_id": customer_id,
        "pickup": {
            "name": "Oakland DC",
            "city": "Oakland",
            "region": "CA",
            "window_start": start.isoformat(),
            "window_end": (start + timedelta(hours=2)).isoformat(),
        },
        "delivery": {
            "name": "Store 12",
            "city": "San Jose",
            "region": "CA",
            "window_start": (start + timedelta(hours=5)).isoformat(),
            "window_end": (start + timedelta(hours=7)).isoformat(),
        },
        "pallets": 12,
        "weight_lb": 7400,
    }
    body.update(overrides)
    return body
