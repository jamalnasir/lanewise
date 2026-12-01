"""Database access: one control database plus one database per company (tenant).

Control database  -> identity (users, organizations, memberships, sessions, invitations),
                     the tenant database registry and global lookup indexes. No business data.
Tenant databases  -> everything a company owns: customers, shipments, events, outbox.

Models declare which side they live on by subclassing ControlBase or TenantBase; each side has
its own Alembic migration tree (migrations/control, migrations/tenant).
"""

import uuid
from collections import OrderedDict
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime

from sqlalchemy import DateTime, TypeDecorator, Uuid
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from app.core.config import get_settings


class ControlBase(DeclarativeBase):
    """Tables in the shared control database."""


class TenantBase(DeclarativeBase):
    """Tables that exist once per company, inside that company's own database."""


def utcnow() -> datetime:
    return datetime.now(UTC)


class UtcDateTime(TypeDecorator):
    """Timestamp column that always comes back timezone-aware in UTC.

    Postgres `timestamptz` already does this; SQLite (local dev, tests) returns naive values,
    which the API would serialize without a zone and browsers would read as local time.
    """

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect) -> datetime | None:
        if value is not None and value.tzinfo is not None:
            value = value.astimezone(UTC)
        return value

    def process_result_value(self, value: datetime | None, dialect) -> datetime | None:
        if value is not None and value.tzinfo is None:
            value = value.replace(tzinfo=UTC)
        return value


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow, onupdate=utcnow)


class TenantMixin:
    """Tenant tables keep tenant_id even though each company has its own database: queries
    still filter on it (defense in depth), and it keeps exports and moves between clusters
    self-describing."""

    tenant_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)


def _engine(url: str) -> AsyncEngine:
    if url.startswith("sqlite"):
        return create_async_engine(url)
    # Small pools per tenant; at scale, put PgBouncer in front of the clusters.
    return create_async_engine(url, pool_pre_ping=True, pool_size=5, max_overflow=5)


# ---------------------------------------------------------------- control database

_control_engine: AsyncEngine | None = None
_control_maker: async_sessionmaker[AsyncSession] | None = None


def configure_control(url: str | None = None) -> AsyncEngine:
    global _control_engine, _control_maker
    _control_engine = _engine(url or get_settings().database_url)
    _control_maker = async_sessionmaker(_control_engine, expire_on_commit=False)
    return _control_engine


def control_engine() -> AsyncEngine:
    return _control_engine or configure_control()


def control_sessionmaker() -> async_sessionmaker[AsyncSession]:
    if _control_maker is None:
        configure_control()
    assert _control_maker is not None
    return _control_maker


async def get_control_session() -> AsyncIterator[AsyncSession]:
    """FastAPI dependency: a session on the control database."""
    async with control_sessionmaker()() as session:
        yield session


# ---------------------------------------------------------------- tenant databases


def tenant_db_name(tenant_id: uuid.UUID) -> str:
    return f"lw_{tenant_id.hex}"


def tenant_url(db_name: str) -> str:
    return get_settings().tenant_database_url.format(db=db_name)


class _TenantEngines:
    """Connection pools for company databases, least recently used evicted past `capacity`."""

    def __init__(self, capacity: int = 200):
        self.capacity = capacity
        self._makers: OrderedDict[str, tuple[AsyncEngine, async_sessionmaker[AsyncSession]]] = (
            OrderedDict()
        )

    async def maker(self, db_name: str) -> async_sessionmaker[AsyncSession]:
        if db_name in self._makers:
            self._makers.move_to_end(db_name)
            return self._makers[db_name][1]
        engine = _engine(tenant_url(db_name))
        maker = async_sessionmaker(engine, expire_on_commit=False)
        self._makers[db_name] = (engine, maker)
        while len(self._makers) > self.capacity:
            _, (old, _) = self._makers.popitem(last=False)
            await old.dispose()
        return maker

    async def dispose_all(self) -> None:
        for engine, _ in self._makers.values():
            await engine.dispose()
        self._makers.clear()


tenant_engines = _TenantEngines()


@asynccontextmanager
async def open_tenant_session(db_name: str) -> AsyncIterator[AsyncSession]:
    maker = await tenant_engines.maker(db_name)
    async with maker() as session:
        yield session


async def reset_engines() -> None:
    """Drop every pool (tests, shutdown)."""
    global _control_engine, _control_maker
    await tenant_engines.dispose_all()
    if _control_engine is not None:
        await _control_engine.dispose()
    _control_engine = None
    _control_maker = None
