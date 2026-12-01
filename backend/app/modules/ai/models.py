"""AI settings (one row per company) and the suggestions agents make.

The API key is encrypted like carrier and Shopify credentials and never returned.
"""

import uuid
from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import JSON, Integer, String, Text, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin, UtcDateTime


class Engine(StrEnum):
    RULES = "rules"  # deterministic, free, always available
    LLM = "llm"  # a language model writes the suggestion; rules are the fallback


class Provider(StrEnum):
    ANTHROPIC = "anthropic"
    OPENAI = "openai"
    GEMINI = "gemini"
    OPENAI_COMPATIBLE = "openai_compatible"  # Ollama, Azure OpenAI, Mistral, Groq, vLLM...


class AISettings(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "ai_settings"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    engine: Mapped[Engine] = mapped_column(String(10), default=Engine.RULES)
    provider: Mapped[str] = mapped_column(String(30), default=Provider.ANTHROPIC)
    model: Mapped[str] = mapped_column(String(120), default="")
    base_url: Mapped[str] = mapped_column(String(300), default="")
    api_key_enc: Mapped[str] = mapped_column(String(2000), default="")
    key_hint: Mapped[str] = mapped_column(String(8), default="")  # last 4 characters
    # {"dispatch": {"enabled": true, "engine": "default"|"rules"|"llm"}, ...}
    agents: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    auto_run: Mapped[bool] = mapped_column(default=True)
    monthly_call_limit: Mapped[int] = mapped_column(Integer, default=500)
    # Usage for the current month ("2026-12"); reset when the month changes.
    usage_month: Mapped[str] = mapped_column(String(7), default="")
    llm_calls: Mapped[int] = mapped_column(Integer, default=0)
    input_tokens: Mapped[int] = mapped_column(Integer, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    last_error: Mapped[str] = mapped_column(String(500), default="")
    last_run_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    # Autonomy policy (see policy.py). Agents' own levels and guardrails live in `agents`.
    paused: Mapped[bool] = mapped_column(default=False)  # master switch: no agent runs
    paused_by: Mapped[str] = mapped_column(String(120), default="")
    paused_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    default_level: Mapped[str] = mapped_column(String(16), default="approve_first")
    capability_max: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)  # kind -> level
    # {"dispatch": {"user_id": "...", "backup_id": "..."}, "customer": {...}, "fleet": {...}}
    approvers: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    require_dismiss_reason: Mapped[bool] = mapped_column(default=False)
    explain_recommendations: Mapped[bool] = mapped_column(default=True)


class SuggestionStatus(StrEnum):
    OPEN = "open"
    APPROVED = "approved"
    DISMISSED = "dismissed"
    FAILED = "failed"  # approving it didn't work (the error is kept)
    EXPIRED = "expired"  # the situation went away on its own


class AgentSuggestion(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "agent_suggestions"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    agent: Mapped[str] = mapped_column(String(20), index=True)  # dispatch|customer|fleet|briefing
    kind: Mapped[str] = mapped_column(String(30))  # assign_driver|email_customer|...
    # Same situation -> same key, so a run never repeats an open or dismissed suggestion.
    dedupe_key: Mapped[str] = mapped_column(String(200), index=True)
    title: Mapped[str] = mapped_column(String(200))
    body: Mapped[str] = mapped_column(Text, default="")
    impact: Mapped[str] = mapped_column(String(120), default="")
    action: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)  # {} = information only
    status: Mapped[SuggestionStatus] = mapped_column(
        String(12), default=SuggestionStatus.OPEN, index=True
    )
    engine: Mapped[str] = mapped_column(String(20), default="rules")  # rules|llm|rules_fallback
    model: Mapped[str] = mapped_column(String(120), default="")
    note: Mapped[str] = mapped_column(String(500), default="")  # why rules were used, errors
    href: Mapped[str] = mapped_column(String(200), default="")
    ref: Mapped[str] = mapped_column(String(60), default="")
    resolved_by: Mapped[str] = mapped_column(String(120), default="")
    resolved_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    level: Mapped[str] = mapped_column(String(16), default="")  # autonomy level when created
    automatic: Mapped[bool] = mapped_column(default=False)  # approved by the agent itself
    dismiss_reason: Mapped[str] = mapped_column(String(500), default="")
