"""Outbox relay worker: publishes unpublished outbox events, then marks them published.

Phase 0 logs events. Phase 1 swaps `publish` for an aiokafka producer (MSK / Redpanda locally);
the at-least-once contract stays the same, so consumers must dedupe on event id.
Run: python -m app.entrypoints.worker
"""

import asyncio
import logging

from sqlalchemy import select

import app.models  # noqa: F401
from app.core.db import get_sessionmaker, utcnow
from app.core.outbox import OutboxEvent

log = logging.getLogger("outbox-relay")


async def publish(event: OutboxEvent) -> None:
    log.info("publish topic=%s key=%s id=%s", event.topic, event.key, event.id)


async def relay_once(batch_size: int = 100) -> int:
    async with get_sessionmaker()() as session:
        rows = await session.scalars(
            select(OutboxEvent)
            .where(OutboxEvent.published_at.is_(None))
            .order_by(OutboxEvent.created_at)
            .limit(batch_size)
            .with_for_update(skip_locked=True)
        )
        events = list(rows)
        for event in events:
            await publish(event)
            event.published_at = utcnow()
        await session.commit()
        return len(events)


async def main() -> None:
    logging.basicConfig(level=logging.INFO)
    while True:
        if await relay_once() == 0:
            await asyncio.sleep(1)


if __name__ == "__main__":
    asyncio.run(main())
