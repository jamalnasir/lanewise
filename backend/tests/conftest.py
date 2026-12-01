import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.db import get_session
from app.entrypoints.api import create_app
from app.models import Base

TENANT = uuid.UUID("11111111-1111-4111-8111-111111111111")
OTHER_TENANT = uuid.UUID("22222222-2222-4222-8222-222222222222")


@pytest.fixture
async def maker() -> AsyncIterator[async_sessionmaker[AsyncSession]]:
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


@pytest.fixture
async def client(maker: async_sessionmaker[AsyncSession]) -> AsyncIterator[AsyncClient]:
    async def _session() -> AsyncIterator[AsyncSession]:
        async with maker() as session:
            yield session

    app = create_app()
    app.dependency_overrides[get_session] = _session
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-Tenant-ID": str(TENANT)},
    ) as c:
        yield c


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
