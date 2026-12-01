"""Transactional outbox: events are written in the same DB transaction as the state change,
then relayed to Kafka by the worker (app.entrypoints.worker). Consumers must be idempotent."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, DateTime, String, Uuid
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, TenantMixin, utcnow


class OutboxEvent(TenantMixin, Base):
    __tablename__ = "outbox_events"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    topic: Mapped[str] = mapped_column(String(120), index=True)
    key: Mapped[str] = mapped_column(String(120))
    payload: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    published_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )


def record_event(
    session: AsyncSession, tenant_id: uuid.UUID, topic: str, key: str, payload: dict[str, Any]
) -> OutboxEvent:
    event = OutboxEvent(tenant_id=tenant_id, topic=topic, key=key, payload=payload)
    session.add(event)
    return event
