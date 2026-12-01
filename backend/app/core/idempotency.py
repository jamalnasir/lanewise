"""Idempotency keys for mutating endpoints, so a retried "book" or "buy label" never runs twice."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, Integer, String, UniqueConstraint, Uuid, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, UtcDateTime, utcnow


class IdempotencyRecord(TenantMixin, TenantBase):
    __tablename__ = "idempotency_keys"
    __table_args__ = (UniqueConstraint("tenant_id", "key", name="uq_idempotency_tenant_key"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    key: Mapped[str] = mapped_column(String(255))
    status_code: Mapped[int] = mapped_column(Integer)
    response: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)


async def find_response(
    session: AsyncSession, tenant_id: uuid.UUID, key: str
) -> IdempotencyRecord | None:
    stmt = select(IdempotencyRecord).where(
        IdempotencyRecord.tenant_id == tenant_id, IdempotencyRecord.key == key
    )
    return (await session.execute(stmt)).scalar_one_or_none()


def store_response(
    session: AsyncSession, tenant_id: uuid.UUID, key: str, status_code: int, body: dict[str, Any]
) -> None:
    session.add(
        IdempotencyRecord(tenant_id=tenant_id, key=key, status_code=status_code, response=body)
    )
