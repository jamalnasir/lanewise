import uuid
from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_control_session, utcnow
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.ai import agents, providers, service
from app.modules.ai.models import AgentSuggestion, AISettings, Provider, SuggestionStatus
from app.modules.ai.providers import LLMConfig
from app.modules.identity.models import ADMIN_ROLES, OPERATOR_ROLES, Organization, User

admin_only = require_role(ADMIN_ROLES)
operators_only = require_role(OPERATOR_ROLES)
settings_router = APIRouter(prefix="/v1/ai/settings", tags=["ai"])
agents_router = APIRouter(prefix="/v1/agents", tags=["ai"])

EngineName = Literal["rules", "llm"]
AgentEngine = Literal["default", "rules", "llm"]
AgentName = Literal["dispatch", "customer", "fleet", "briefing"]


class AgentSettingIn(BaseModel):
    enabled: bool = True
    engine: AgentEngine = "default"


class AgentSettingOut(AgentSettingIn):
    id: str
    label: str
    description: str
    effective_engine: EngineName


class UsageOut(BaseModel):
    month: str
    llm_calls: int
    input_tokens: int
    output_tokens: int


class AISettingsOut(BaseModel):
    """The API key is never returned; `key_hint` is its last four characters."""

    engine: EngineName
    provider: Provider
    model: str
    base_url: str
    has_key: bool
    key_hint: str
    llm_ready: bool
    llm_not_ready_reason: str
    agents: list[AgentSettingOut]
    auto_run: bool
    monthly_call_limit: int
    usage: UsageOut
    last_error: str
    last_run_at: datetime | None
    providers: list[dict]


class AISettingsIn(BaseModel):
    engine: EngineName = "rules"
    provider: Provider = Provider.ANTHROPIC
    model: str = Field(default="", max_length=120)
    base_url: str = Field(default="", max_length=300)
    api_key: str | None = Field(
        default=None, max_length=1000, description="Leave out to keep the saved key"
    )
    clear_key: bool = False
    agents: dict[AgentName, AgentSettingIn] = Field(default_factory=dict)
    auto_run: bool = True
    monthly_call_limit: int = Field(default=500, ge=0, le=100_000)


class TestIn(BaseModel):
    provider: Provider | None = None
    model: str | None = Field(default=None, max_length=120)
    base_url: str | None = Field(default=None, max_length=300)
    api_key: str | None = Field(default=None, max_length=1000)


class TestOut(BaseModel):
    ok: bool
    message: str
    latency_ms: int


def _settings_out(row: AISettings) -> AISettingsOut:
    reason = agents.llm_ready(row)
    month = agents.month_now()
    same = row.usage_month == month
    return AISettingsOut(
        engine=row.engine,
        provider=row.provider,
        model=row.model,
        base_url=row.base_url,
        has_key=bool(row.api_key_enc),
        key_hint=row.key_hint,
        llm_ready=not reason,
        llm_not_ready_reason=reason,
        agents=[
            AgentSettingOut(
                id=a,
                label=meta["label"],
                description=meta["description"],
                effective_engine=agents.effective_engine(row, a),
                **agents.agent_config(row, a),
            )
            for a, meta in agents.AGENTS.items()
        ],
        auto_run=row.auto_run,
        monthly_call_limit=row.monthly_call_limit,
        usage=UsageOut(
            month=month,
            llm_calls=row.llm_calls if same else 0,
            input_tokens=row.input_tokens if same else 0,
            output_tokens=row.output_tokens if same else 0,
        ),
        last_error=row.last_error,
        last_run_at=row.last_run_at,
        providers=providers.PROVIDERS,
    )


@settings_router.get("", response_model=AISettingsOut)
async def get_ai_settings(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    row = await agents.get_settings_row(session, tenant.tenant_id)
    await session.commit()
    return _settings_out(row)


@settings_router.put("", response_model=AISettingsOut)
async def put_ai_settings(
    body: AISettingsIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Saves the engine and provider. A new key (or a new provider or model while the LLM is
    in use) is tested first, and nothing is saved unless the test works."""
    row = await service.update_settings(
        session,
        tenant.tenant_id,
        engine=body.engine,
        provider=body.provider,
        model=body.model,
        base_url=body.base_url,
        api_key=body.api_key,
        clear_key=body.clear_key,
        agent_settings={k: v.model_dump() for k, v in body.agents.items()},
        auto_run=body.auto_run,
        monthly_call_limit=body.monthly_call_limit,
        by=tenant.user_id,
    )
    return _settings_out(row)


@settings_router.post("/test", response_model=TestOut)
async def test_ai_settings(
    body: TestIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Tries the given provider setup (or the saved one) without saving it. The saved key is
    used when no key is given and the provider is unchanged."""
    row = await agents.get_settings_row(session, tenant.tenant_id)
    saved = agents.llm_config(row)
    provider = body.provider or row.provider
    key = (body.api_key or "").strip() or (saved.api_key if provider == row.provider else "")
    cfg = LLMConfig(
        provider=provider,
        model=(body.model if body.model is not None else row.model).strip(),
        api_key=key,
        base_url=(body.base_url if body.base_url is not None else row.base_url).strip(),
    )
    await session.rollback()
    r = await service.test_connection(cfg)
    return TestOut(ok=r.ok, message=r.message, latency_ms=r.latency_ms)


# ---------------------------------------------------------------- agents and suggestions


class AgentOut(BaseModel):
    id: str
    label: str
    description: str
    enabled: bool
    engine: EngineName  # what it will use on the next run
    engine_setting: AgentEngine
    open: int
    approved_7d: int
    dismissed_7d: int
    llm_written_7d: int
    last_suggestion_at: datetime | None


class AgentsOut(BaseModel):
    agents: list[AgentOut]
    engine: EngineName
    provider: str
    model: str
    llm_ready: bool
    auto_run: bool
    last_run_at: datetime | None
    last_error: str


class SuggestionOut(BaseModel):
    id: uuid.UUID
    agent: str
    agent_label: str
    kind: str
    title: str
    body: str
    impact: str
    action: dict
    status: SuggestionStatus
    engine: str
    model: str
    note: str
    href: str
    ref: str
    resolved_by: str
    resolved_at: datetime | None
    created_at: datetime


class SuggestionsOut(BaseModel):
    items: list[SuggestionOut]
    open: int


class RunOut(BaseModel):
    created: int
    expired: int
    llm_calls: int
    fallbacks: int
    errors: list[str]


class ApproveIn(BaseModel):
    """For customer emails: the text as edited before sending."""

    subject: str | None = Field(default=None, max_length=200)
    body: str | None = Field(default=None, max_length=10_000)


def _suggestion_out(s: AgentSuggestion) -> SuggestionOut:
    return SuggestionOut(
        id=s.id,
        agent=s.agent,
        agent_label=agents.AGENTS.get(s.agent, {}).get("label", s.agent),
        kind=s.kind,
        title=s.title,
        body=s.body,
        impact=s.impact,
        action=s.action or {},
        status=s.status,
        engine=s.engine,
        model=s.model,
        note=s.note,
        href=s.href,
        ref=s.ref,
        resolved_by=s.resolved_by,
        resolved_at=s.resolved_at,
        created_at=s.created_at,
    )


async def _person(control: AsyncSession, user_id: uuid.UUID) -> str:
    user = await control.get(User, user_id)
    return user.name if user else "Someone"


@agents_router.get("", response_model=AgentsOut)
async def list_agents(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    t = tenant.tenant_id
    row = await agents.get_settings_row(session, t)
    await session.commit()
    since = utcnow() - timedelta(days=7)
    rows = await session.execute(
        select(
            AgentSuggestion.agent,
            AgentSuggestion.status,
            AgentSuggestion.engine,
            func.count(),
            func.max(AgentSuggestion.created_at),
        )
        .where(AgentSuggestion.tenant_id == t)
        .where(
            (AgentSuggestion.status == SuggestionStatus.OPEN)
            | (AgentSuggestion.created_at >= since)
        )
        .group_by(AgentSuggestion.agent, AgentSuggestion.status, AgentSuggestion.engine)
    )
    stats: dict[str, dict] = {
        a: {"open": 0, "approved": 0, "dismissed": 0, "llm": 0, "last": None} for a in agents.AGENTS
    }
    for agent, status, engine, n, last in rows:
        st = stats.setdefault(
            agent, {"open": 0, "approved": 0, "dismissed": 0, "llm": 0, "last": None}
        )
        if status in ("open", "approved", "dismissed"):
            st[status] += n
        if engine == "llm":
            st["llm"] += n
        if last and (st["last"] is None or last > st["last"]):
            st["last"] = last
    return AgentsOut(
        agents=[
            AgentOut(
                id=a,
                label=meta["label"],
                description=meta["description"],
                enabled=agents.agent_config(row, a)["enabled"],
                engine=agents.effective_engine(row, a),
                engine_setting=agents.agent_config(row, a)["engine"],
                open=stats[a]["open"],
                approved_7d=stats[a]["approved"],
                dismissed_7d=stats[a]["dismissed"],
                llm_written_7d=stats[a]["llm"],
                last_suggestion_at=stats[a]["last"],
            )
            for a, meta in agents.AGENTS.items()
        ],
        engine=row.engine,
        provider=row.provider,
        model=row.model,
        llm_ready=not agents.llm_ready(row),
        auto_run=row.auto_run,
        last_run_at=row.last_run_at,
        last_error=row.last_error,
    )


@agents_router.get("/suggestions", response_model=SuggestionsOut)
async def list_suggestions(
    agent: AgentName | None = None,
    status: Literal["open", "resolved", "all"] = "open",
    limit: int = Query(default=50, ge=1, le=200),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    t = tenant.tenant_id
    stmt = select(AgentSuggestion).where(AgentSuggestion.tenant_id == t)
    if agent:
        stmt = stmt.where(AgentSuggestion.agent == agent)
    if status == "open":
        stmt = stmt.where(AgentSuggestion.status == SuggestionStatus.OPEN)
    elif status == "resolved":
        stmt = stmt.where(AgentSuggestion.status != SuggestionStatus.OPEN)
    order = AgentSuggestion.resolved_at if status == "resolved" else AgentSuggestion.created_at
    items = list(await session.scalars(stmt.order_by(order.desc()).limit(limit)))
    open_count = await session.scalar(
        select(func.count())
        .select_from(AgentSuggestion)
        .where(AgentSuggestion.tenant_id == t, AgentSuggestion.status == SuggestionStatus.OPEN)
    )
    return SuggestionsOut(items=[_suggestion_out(s) for s in items], open=open_count or 0)


@agents_router.post("/run", response_model=RunOut)
async def run_agents(
    agent: AgentName | None = None,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Runs the enabled agents now (the worker also runs them every 15 minutes)."""
    from app.modules.workspace.service import customer_identity

    org = await control.get(Organization, tenant.tenant_id)
    sender, _ = await customer_identity(session, tenant.tenant_id, org.name if org else "Lanewise")
    r = await agents.run(session, tenant.tenant_id, sender, only=agent)
    return RunOut(
        created=r.created,
        expired=r.expired,
        llm_calls=r.llm_calls,
        fallbacks=r.fallbacks,
        errors=sorted(set(r.errors)),
    )


@agents_router.post("/suggestions/{suggestion_id}/approve", response_model=SuggestionOut)
async def approve_suggestion(
    suggestion_id: uuid.UUID,
    body: ApproveIn | None = None,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Carries out the suggestion: assigns the driver, sends the email, or books the truck in."""
    s = await service.get_suggestion(session, tenant.tenant_id, suggestion_id)
    s = await service.approve(
        session,
        tenant.tenant_id,
        s,
        by=await _person(control, tenant.user_id),
        company=org.name
        if (org := await control.get(Organization, tenant.tenant_id))
        else "Lanewise",
        subject=body.subject if body else None,
        body=body.body if body else None,
    )
    return _suggestion_out(s)


@agents_router.post("/suggestions/{suggestion_id}/dismiss", response_model=SuggestionOut)
async def dismiss_suggestion(
    suggestion_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    s = await service.get_suggestion(session, tenant.tenant_id, suggestion_id)
    s = await service.dismiss(
        session, tenant.tenant_id, s, by=await _person(control, tenant.user_id)
    )
    return _suggestion_out(s)
