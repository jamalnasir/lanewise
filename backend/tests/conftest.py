"""Test harness: a fresh control database per test, plus one database per company.

Two backends:
  default                 SQLite files in a temp folder (fast, no services needed)
  TEST_POSTGRES_URL=...   real Postgres: a throwaway control database per test, and every
                          sign-up runs CREATE DATABASE for the company; all dropped afterwards.
                          e.g. postgresql+asyncpg://logistics:logistics@localhost:5432/postgres

Signing up through the API provisions the company database with the real tenant migrations,
so these tests also cover provisioning and the migration tree.
"""

import os
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import get_settings
from app.core.db import configure_control, control_engine, control_sessionmaker, reset_engines
from app.core.email import get_dev_mailbox
from app.core.ratelimit import login_limiter, mfa_limiter, reset_limiter
from app.models import ControlBase
from app.modules.identity.models import TenantDatabase
from app.modules.identity.provisioning import forget_cached

PASSWORD = "correct-horse-battery"
TEST_POSTGRES_URL = os.environ.get("TEST_POSTGRES_URL", "")


def _pg_url(database: str) -> str:
    """Server URL from TEST_POSTGRES_URL with another database name (keeps ?ssl=... etc.)."""
    rendered = (
        make_url(TEST_POSTGRES_URL).set(database="__DB__").render_as_string(hide_password=False)
    )
    return rendered.replace("__DB__", database)


async def _pg_admin(sql: str) -> None:
    engine = create_async_engine(_pg_url("postgres"), isolation_level="AUTOCOMMIT")
    try:
        async with engine.connect() as conn:
            await conn.execute(text(sql))
    finally:
        await engine.dispose()


@pytest.fixture(autouse=True)
async def databases(tmp_path, monkeypatch) -> AsyncIterator[None]:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("MAIL_HOST", "")  # keep emails in memory, never hit a local SMTP server
    # In-process rate limits (tests/test_ratelimit.py covers the Redis backend).
    monkeypatch.setenv("REDIS_URL", "")
    # Labels go to this test's temp folder, never the developer's backend/data/files.
    monkeypatch.setenv("FILES_BUCKET", "")
    monkeypatch.setenv("FILES_LOCAL_DIR", (tmp_path / "files").as_posix())
    # No Lanewise label fee and no Stripe unless a test turns them on (tests/test_billing.py).
    monkeypatch.setenv("LABEL_FEE", "0")
    monkeypatch.setenv("STRIPE_SECRET", "")
    monkeypatch.setenv("STRIPE_WEBHOOK_SECRET", "")
    control_db = ""
    if TEST_POSTGRES_URL:
        control_db = f"lwtest_{uuid.uuid4().hex[:16]}"
        await _pg_admin(f'CREATE DATABASE "{control_db}"')
        monkeypatch.setenv("DATABASE_URL", _pg_url(control_db))
        monkeypatch.setenv("TENANT_DATABASE_URL", _pg_url("{db}"))
    else:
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
    company_dbs: list[str] = []
    if TEST_POSTGRES_URL:
        async with control_sessionmaker()() as control:
            company_dbs = list(await control.scalars(select(TenantDatabase.db_name)))
    await reset_engines()
    get_settings.cache_clear()
    for name in [*company_dbs, control_db] if TEST_POSTGRES_URL else []:
        await _pg_admin(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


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
