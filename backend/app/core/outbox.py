"""Transactional outbox: events are written in the same DB transaction as the state change,
then relayed to Kafka by the worker (app.entrypoints.worker). Consumers must be idempotent.

Every event also records who caused it (a person, an AI agent, a customer portal, or the
system), which makes the outbox the company's audit log. The actor comes from a context
variable: the API sets it for the signed-in person, agents and the worker set their own.
"""

import uuid
from contextvars import ContextVar, Token
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, String, Uuid
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, UtcDateTime, utcnow


@dataclass(frozen=True)
class Actor:
    kind: str  # person | agent | customer | system
    name: str
    id: str = ""
    source: str = ""  # "Chrome on Windows", "Return portal", "Automation"...


SYSTEM = Actor("system", "Lanewise", source="Automation")
_actor: ContextVar[Actor] = ContextVar("lanewise_actor", default=SYSTEM)


def set_actor(actor: Actor) -> Token[Actor]:
    return _actor.set(actor)


def reset_actor(token: Token[Actor]) -> None:
    _actor.reset(token)


def current_actor() -> Actor:
    return _actor.get()


def describe_client(user_agent: str) -> str:
    """'Chrome on Windows' from a User-Agent header (good enough for an audit trail)."""
    ua = user_agent or ""
    if not ua:
        return "API"
    browser = next(
        (
            name
            for key, name in (
                ("Edg/", "Edge"),
                ("OPR/", "Opera"),
                ("Firefox/", "Firefox"),
                ("Chrome/", "Chrome"),
                ("Safari/", "Safari"),
            )
            if key in ua
        ),
        "",
    )
    system = next(
        (
            name
            for key, name in (
                ("iPhone", "iPhone"),
                ("iPad", "iPad"),
                ("Android", "Android"),
                ("Windows", "Windows"),
                ("Mac OS X", "Mac"),
                ("Linux", "Linux"),
            )
            if key in ua
        ),
        "",
    )
    if browser and system:
        return f"{browser} on {system}"
    return browser or system or "API"


class OutboxEvent(TenantMixin, TenantBase):
    __tablename__ = "outbox_events"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    topic: Mapped[str] = mapped_column(String(120), index=True)
    key: Mapped[str] = mapped_column(String(120))
    payload: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow, index=True)
    published_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True, index=True)
    actor_kind: Mapped[str] = mapped_column(String(12), default="system", server_default="system")
    actor_id: Mapped[str] = mapped_column(String(64), default="", server_default="")
    actor_name: Mapped[str] = mapped_column(String(160), default="", server_default="")
    source: Mapped[str] = mapped_column(String(80), default="", server_default="")


def record_event(
    session: AsyncSession, tenant_id: uuid.UUID, topic: str, key: str, payload: dict[str, Any]
) -> OutboxEvent:
    actor = current_actor()
    event = OutboxEvent(
        tenant_id=tenant_id,
        topic=topic,
        key=key,
        payload=payload,
        actor_kind=actor.kind,
        actor_id=actor.id,
        actor_name=actor.name,
        source=actor.source,
    )
    session.add(event)
    return event
