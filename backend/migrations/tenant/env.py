"""Migrations applied to each company's own database.

Target, in order of precedence:
  1. config.attributes["url"]   (set by provisioning when a company signs up)
  2. -x url=<database url>      (one database from the command line)
  3. otherwise every ACTIVE company database listed in the control registry
"""

import asyncio
from logging.config import fileConfig

from alembic import context
from sqlalchemy import select
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import get_settings
from app.core.db import tenant_url
from app.models import TenantBase

config = context.config
if config.config_file_name is not None and not config.attributes.get("url"):
    fileConfig(config.config_file_name)

target_metadata = TenantBase.metadata


def _render_item(type_, obj, autogen_context):
    """Render app.core.db.UtcDateTime as a plain timestamptz so migrations import nothing
    from the app."""
    if type_ == "type" and obj.__class__.__name__ == "UtcDateTime":
        return "sa.DateTime(timezone=True)"
    return False


def _run(connection) -> None:
    context.configure(
        connection=connection, target_metadata=target_metadata, render_item=_render_item
    )
    with context.begin_transaction():
        context.run_migrations()


async def _migrate(url: str) -> None:
    engine = create_async_engine(url)
    async with engine.connect() as connection:
        await connection.run_sync(_run)
    await engine.dispose()


async def _all_tenant_urls() -> list[str]:
    from app.modules.identity.models import TenantDatabase, TenantDbStatus

    control = create_async_engine(get_settings().database_url)
    try:
        async with control.connect() as conn:
            names = (
                await conn.execute(
                    select(TenantDatabase.db_name).where(
                        TenantDatabase.status == TenantDbStatus.ACTIVE
                    )
                )
            ).scalars()
            return [tenant_url(n) for n in names]
    finally:
        await control.dispose()


async def _online() -> None:
    single = config.attributes.get("url") or context.get_x_argument(as_dictionary=True).get("url")
    urls = [single] if single else await _all_tenant_urls()
    for url in urls:
        print(f"migrating company database {make_url(url).database}")
        await _migrate(url)


if context.is_offline_mode():
    raise SystemExit("Offline SQL generation: pass -x url=<database url> and use --sql")
else:
    asyncio.run(_online())
