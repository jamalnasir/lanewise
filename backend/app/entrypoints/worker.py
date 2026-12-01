"""Outbox relay worker: publishes unpublished outbox events from every company database.

Phase 0/1 logs events. Swapping `publish` for an aiokafka producer (MSK, Redpanda locally)
keeps the same at-least-once contract, so consumers must dedupe on event id.
With many companies, shard the tenant list across worker replicas (hash of tenant_id).
Run: python -m app.entrypoints.worker
"""

import asyncio
import logging

from sqlalchemy import select

import app.models  # noqa: F401
from app.core.db import control_sessionmaker, open_tenant_session, utcnow
from app.core.outbox import OutboxEvent
from app.modules.identity.models import TenantDatabase, TenantDbStatus

log = logging.getLogger("outbox-relay")


async def publish(db_name: str, event: OutboxEvent) -> None:
    log.info("publish db=%s topic=%s key=%s id=%s", db_name, event.topic, event.key, event.id)


async def active_tenant_databases() -> list[str]:
    async with control_sessionmaker()() as control:
        return list(
            await control.scalars(
                select(TenantDatabase.db_name).where(TenantDatabase.status == TenantDbStatus.ACTIVE)
            )
        )


async def relay_tenant(db_name: str, batch_size: int = 100) -> int:
    async with open_tenant_session(db_name) as session:
        rows = await session.scalars(
            select(OutboxEvent)
            .where(OutboxEvent.published_at.is_(None))
            .order_by(OutboxEvent.created_at)
            .limit(batch_size)
            .with_for_update(skip_locked=True)
        )
        events = list(rows)
        for event in events:
            await publish(db_name, event)
            event.published_at = utcnow()
        await session.commit()
        return len(events)


async def relay_once() -> int:
    total = 0
    for db_name in await active_tenant_databases():
        try:
            total += await relay_tenant(db_name)
        except Exception:  # one broken company database must not stop the others
            log.exception("relay failed for %s", db_name)
    return total


async def main() -> None:
    logging.basicConfig(level=logging.INFO)
    while True:
        if await relay_once() == 0:
            await asyncio.sleep(1)


if __name__ == "__main__":
    asyncio.run(main())
