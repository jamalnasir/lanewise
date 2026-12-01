"""Communication: conversations with customers, drivers and the team, their messages, and
reusable message templates (company database).

A conversation links to the customer, contact, driver and shipment it is about (all optional)
and keeps display copies (name, last_preview) so the thread list needs no joins. Links are
SET NULL on delete: the history stays when a customer or shipment goes away.
"""

import uuid
from datetime import datetime
from enum import StrEnum

from sqlalchemy import Boolean, ForeignKey, Integer, String, Text, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin, UtcDateTime, utcnow


class ConversationKind(StrEnum):
    CUSTOMER = "customer"
    DRIVER = "driver"
    INTERNAL = "internal"


class Channel(StrEnum):
    EMAIL = "email"
    SMS = "sms"
    NOTE = "note"  # internal: nothing leaves Lanewise


class ConversationStatus(StrEnum):
    OPEN = "open"
    ARCHIVED = "archived"


class Direction(StrEnum):
    IN = "in"
    OUT = "out"
    NOTE = "note"  # internal note, only the team sees it
    EVENT = "event"  # something that happened (a status change), shown inline


class AuthorKind(StrEnum):
    PERSON = "person"
    AGENT = "agent"
    CUSTOMER = "customer"
    DRIVER = "driver"
    SYSTEM = "system"


class MessageStatus(StrEnum):
    SENT = "sent"
    FAILED = "failed"
    DRAFT = "draft"


class Conversation(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "conversations"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    kind: Mapped[ConversationKind] = mapped_column(String(12), index=True)
    customer_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("customers.id", ondelete="SET NULL"), nullable=True, index=True
    )
    contact_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("contacts.id", ondelete="SET NULL"), nullable=True
    )
    driver_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("drivers.id", ondelete="SET NULL"), nullable=True, index=True
    )
    shipment_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("shipments.id", ondelete="SET NULL"), nullable=True
    )
    name: Mapped[str] = mapped_column(String(160), default="")  # who it's with (display copy)
    subject: Mapped[str] = mapped_column(String(200), default="")
    channel: Mapped[Channel] = mapped_column(String(8), default=Channel.EMAIL)
    status: Mapped[ConversationStatus] = mapped_column(
        String(10), default=ConversationStatus.OPEN, index=True
    )
    last_message_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow, index=True)
    last_preview: Mapped[str] = mapped_column(String(300), default="")
    unread: Mapped[bool] = mapped_column(Boolean, default=False)


class Message(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "messages"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    conversation_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("conversations.id", ondelete="CASCADE"), index=True
    )
    direction: Mapped[Direction] = mapped_column(String(6))
    channel: Mapped[Channel] = mapped_column(String(8), default=Channel.EMAIL)
    author_name: Mapped[str] = mapped_column(String(120), default="")
    author_kind: Mapped[AuthorKind] = mapped_column(String(10), default=AuthorKind.PERSON)
    # Agent messages: the person who approved the send.
    approved_by: Mapped[str] = mapped_column(String(120), default="")
    to_address: Mapped[str] = mapped_column(String(254), default="")
    subject: Mapped[str] = mapped_column(String(200), default="")
    body: Mapped[str] = mapped_column(Text, default="")
    sent_at: Mapped[datetime] = mapped_column(UtcDateTime(), default=utcnow)
    status: Mapped[MessageStatus] = mapped_column(String(8), default=MessageStatus.SENT)
    error: Mapped[str] = mapped_column(String(300), default="")


class MessageTemplate(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "message_templates"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(120))
    channel: Mapped[Channel] = mapped_column(String(8), default=Channel.EMAIL)
    subject: Mapped[str] = mapped_column(String(200), default="")
    # May contain {first name}, {shipment}, {eta}, {window}, {link}, {driver}.
    body: Mapped[str] = mapped_column(Text, default="")
    # Recorded preference only: the customer agent may send this on its own. Nothing sends
    # automatically because of it.
    auto_send: Mapped[bool] = mapped_column(Boolean, default=False)
    use_count: Mapped[int] = mapped_column(Integer, default=0)
