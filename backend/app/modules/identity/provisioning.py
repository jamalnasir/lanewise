"""Create, migrate and look up company (tenant) databases."""

import asyncio
import logging
import uuid
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import select, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.core.db import tenant_db_name, tenant_url, utcnow
from app.core.errors import DomainError
from app.modules.identity.models import TenantDatabase, TenantDbStatus

log = logging.getLogger("provisioning")
BACKEND_DIR = Path(__file__).resolve().parents[3]


class WorkspaceUnavailable(DomainError):
    status_code = 503
    code = "workspace_unavailable"


async def _create_database(db_name: str) -> None:
    url = make_url(tenant_url(db_name))
    if url.get_backend_name() == "sqlite":
        if url.database and url.database != ":memory:":
            Path(url.database).parent.mkdir(parents=True, exist_ok=True)
        return
    # CREATE DATABASE can't run inside a transaction: connect to the server's maintenance DB.
    admin = create_async_engine(url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    try:
        async with admin.connect() as conn:
            exists = await conn.scalar(
                text("SELECT 1 FROM pg_database WHERE datname = :n"), {"n": db_name}
            )
            if not exists:
                # db_name comes from tenant_db_name(): lw_ + 32 hex chars, safe to quote.
                await conn.execute(text(f'CREATE DATABASE "{db_name}"'))
    finally:
        await admin.dispose()


def _upgrade_sync(url: str) -> None:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"), ini_section="tenant")
    cfg.set_main_option("script_location", str(BACKEND_DIR / "migrations" / "tenant"))
    cfg.attributes["url"] = url
    command.upgrade(cfg, "head")


async def migrate_tenant_database(db_name: str) -> None:
    # Alembic's env runs its own event loop, so give it a worker thread.
    await asyncio.to_thread(_upgrade_sync, tenant_url(db_name))


async def create_tenant_database(tenant_id: uuid.UUID) -> str:
    """Create and migrate the database for a new company. Returns its database name.
    Runs before the control rows are committed, so a failure leaves no half-made workspace."""
    db_name = tenant_db_name(tenant_id)
    try:
        await _create_database(db_name)
        await migrate_tenant_database(db_name)
    except Exception as exc:
        log.exception("provisioning failed for tenant %s", tenant_id)
        raise WorkspaceUnavailable(
            "We couldn't set up your workspace just now. Please try again in a minute."
        ) from exc
    return db_name


def registry_row(tenant_id: uuid.UUID, db_name: str) -> TenantDatabase:
    return TenantDatabase(
        tenant_id=tenant_id,
        db_name=db_name,
        status=TenantDbStatus.ACTIVE,
        migrated_at=utcnow(),
    )


# tenant_id -> db_name for active databases. Entries never change once active, so this
# only saves a control-database read per request. Anything that suspends or moves a
# workspace must call forget_cached(tenant_id) (and, with several API pods, broadcast it).
_db_names: dict[uuid.UUID, str] = {}


async def tenant_db_for(control: AsyncSession, tenant_id: uuid.UUID) -> str:
    if tenant_id in _db_names:
        return _db_names[tenant_id]
    row = await control.scalar(select(TenantDatabase).where(TenantDatabase.tenant_id == tenant_id))
    if row is None or row.status != TenantDbStatus.ACTIVE:
        raise WorkspaceUnavailable("This workspace is not available right now.")
    _db_names[tenant_id] = row.db_name
    return row.db_name


def forget_cached(tenant_id: uuid.UUID | None = None) -> None:
    if tenant_id is None:
        _db_names.clear()
    else:
        _db_names.pop(tenant_id, None)
