import csv
import io
import uuid
from datetime import date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_control_session, utcnow
from app.core.errors import Conflict, DomainError
from app.core.files import CSV, file_route
from app.core.outbox import record_event
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.ai import agents, policy, providers, reporting, service
from app.modules.ai.models import AgentSuggestion, AISettings, Provider, SuggestionStatus
from app.modules.ai.providers import LLMConfig
from app.modules.identity.models import (
    ADMIN_ROLES,
    OPERATOR_ROLES,
    Membership,
    Organization,
    User,
)

admin_only = require_role(ADMIN_ROLES)
operators_only = require_role(OPERATOR_ROLES)
settings_router = APIRouter(prefix="/v1/ai/settings", tags=["ai"])
policy_router = APIRouter(prefix="/v1/ai/policy", tags=["ai"])
agents_router = APIRouter(prefix="/v1/agents", tags=["ai"])

EngineName = Literal["rules", "llm"]
AgentEngine = Literal["default", "rules", "llm"]
AgentName = Literal[
    "dispatch",
    "customer",
    "fleet",
    "route",
    "exception",
    "briefing",
    "stock",
    "returns",
    "orders",
    "coldchain",
    "inbox",
    "account",
    "credit",
    "customs",
]
Level = Literal["observe", "recommend", "draft", "approve_first", "autonomous"]
Area = Literal["dispatch", "customer", "fleet"]
Decision = Literal["automatic", "approved", "dismissed", "waiting", "expired", "failed"]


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
    level: str = ""
    automatic: bool = False
    dismiss_reason: str = ""
    waiting_for: str = ""  # the approver's name, while it waits for one
    decision: Decision = "waiting"
    decision_text: str = ""


class SuggestionsOut(BaseModel):
    items: list[SuggestionOut]
    open: int


class RunOut(BaseModel):
    created: int
    expired: int
    llm_calls: int
    fallbacks: int
    errors: list[str]
    auto_approved: int = 0
    notes: list[str] = Field(default_factory=list)


class AgentsPaused(Conflict):
    code = "agents_paused"


class DismissIn(BaseModel):
    reason: str = Field(default="", max_length=500)


class ApproveIn(BaseModel):
    """For customer emails: the text as edited before sending."""

    subject: str | None = Field(default=None, max_length=200)
    body: str | None = Field(default=None, max_length=10_000)


def _waiting_for(s: AgentSuggestion, names: dict[str, str]) -> str:
    if s.status != SuggestionStatus.OPEN or not s.action:
        return ""
    return names.get(policy.AREA_BY_AGENT.get(s.agent, ""), "")


def _suggestion_out(s: AgentSuggestion, names: dict[str, str] | None = None) -> SuggestionOut:
    waiting = _waiting_for(s, names or {})
    return SuggestionOut(
        level=s.level,
        automatic=s.automatic,
        dismiss_reason=s.dismiss_reason,
        waiting_for=waiting,
        decision=reporting.decision(s),
        decision_text=reporting.decision_text(s, waiting),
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
    actionable: bool = Query(default=False, description="Only ones with an action to approve"),
    limit: int = Query(default=50, ge=1, le=200),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    t = tenant.tenant_id
    row = await agents.get_settings_row(session, t)
    names = await _approver_names(control, row)
    stmt = select(AgentSuggestion).where(AgentSuggestion.tenant_id == t)
    if agent:
        stmt = stmt.where(AgentSuggestion.agent == agent)
    if status == "open":
        stmt = stmt.where(AgentSuggestion.status == SuggestionStatus.OPEN)
    elif status == "resolved":
        stmt = stmt.where(AgentSuggestion.status != SuggestionStatus.OPEN)
    order = AgentSuggestion.resolved_at if status == "resolved" else AgentSuggestion.created_at
    if actionable:
        # JSON can't be compared portably in SQL; an empty action is information only.
        items = [s for s in await session.scalars(stmt.order_by(order.desc())) if s.action]
        items = items[:limit]
    else:
        items = list(await session.scalars(stmt.order_by(order.desc()).limit(limit)))
    open_count = await session.scalar(
        select(func.count())
        .select_from(AgentSuggestion)
        .where(AgentSuggestion.tenant_id == t, AgentSuggestion.status == SuggestionStatus.OPEN)
    )
    await session.commit()
    return SuggestionsOut(items=[_suggestion_out(s, names) for s in items], open=open_count or 0)


@agents_router.post("/run", response_model=RunOut)
async def run_agents(
    agent: AgentName | None = None,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Runs the enabled agents now (the worker also runs them every 15 minutes). Refused while
    the workspace has paused its agents."""
    from app.modules.workspace.service import customer_identity

    if (await agents.get_settings_row(session, tenant.tenant_id)).paused:
        await session.rollback()
        raise AgentsPaused("The agents are paused. Resume them to run.")
    org = await control.get(Organization, tenant.tenant_id)
    sender, _ = await customer_identity(session, tenant.tenant_id, org.name if org else "Lanewise")
    r = await agents.run(session, tenant.tenant_id, sender, only=agent)
    return RunOut(
        created=r.created,
        expired=r.expired,
        llm_calls=r.llm_calls,
        fallbacks=r.fallbacks,
        errors=sorted(set(r.errors)),
        auto_approved=r.auto_approved,
        notes=r.notes,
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
    body: DismissIn | None = None,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Dismisses it. The reason is required when the workspace policy asks for one."""
    s = await service.get_suggestion(session, tenant.tenant_id, suggestion_id)
    s = await service.dismiss(
        session,
        tenant.tenant_id,
        s,
        by=await _person(control, tenant.user_id),
        reason=body.reason if body else "",
    )
    return _suggestion_out(s)


# ---------------------------------------------------------------- autonomy policy


async def _approver_names(control: AsyncSession, row: AISettings) -> dict[str, str]:
    """area -> the approver's name, for areas with one."""
    wanted = {area: policy.approver_ids(row, area) for area in policy.AREAS}
    ids: set[uuid.UUID] = set()
    for values in wanted.values():
        for v in values:
            try:
                ids.add(uuid.UUID(v))
            except ValueError:
                continue
    if not ids:
        return {}
    names = {
        str(k): v
        for k, v in (await control.execute(select(User.id, User.name).where(User.id.in_(ids))))
    }
    return {area: names[v[0]] for area, v in wanted.items() if v and v[0] in names}


async def _member_ids(control: AsyncSession, tenant_id: uuid.UUID) -> set[str]:
    """Members who may approve: everyone except read-only viewers."""
    rows = await control.scalars(
        select(Membership.user_id).where(
            Membership.tenant_id == tenant_id, Membership.role.in_(OPERATOR_ROLES)
        )
    )
    return {str(x) for x in rows}


class LevelOut(BaseModel):
    id: Level
    label: str
    description: str


class PolicyCapabilityOut(BaseModel):
    kind: str
    agent: str
    agent_label: str
    label: str
    description: str
    info_only: bool
    max_level: Level  # the workspace maximum
    hard_max: Level  # the highest Lanewise allows for this kind
    recommended_max: Level


class ApproverOut(BaseModel):
    area: Area
    label: str
    user_id: uuid.UUID | None
    backup_id: uuid.UUID | None


class PolicyOut(BaseModel):
    default_level: Level
    levels: list[LevelOut]
    capabilities: list[PolicyCapabilityOut]
    approvers: list[ApproverOut]
    require_dismiss_reason: bool
    explain_recommendations: bool
    paused: bool
    paused_by: str
    paused_at: datetime | None


class ApproverIn(BaseModel):
    user_id: uuid.UUID | None = None
    backup_id: uuid.UUID | None = None


class PolicyIn(BaseModel):
    default_level: Level = "approve_first"
    capability_max: dict[str, Level] = Field(default_factory=dict)
    approvers: dict[Area, ApproverIn] = Field(default_factory=dict)
    require_dismiss_reason: bool = False
    explain_recommendations: bool = True
    paused: bool = False


def _uuid_or_none(value: str | None) -> uuid.UUID | None:
    try:
        return uuid.UUID(value) if value else None
    except ValueError:
        return None


def _policy_out(row: AISettings) -> PolicyOut:
    return PolicyOut(
        default_level=row.default_level if row.default_level in policy.LEVELS else "approve_first",
        levels=[LevelOut(**x) for x in policy.LEVEL_INFO],
        capabilities=[
            PolicyCapabilityOut(
                kind=kind,
                agent=c["agent"],
                agent_label=agents.AGENTS[c["agent"]]["label"],
                label=c["label"],
                description=c["description"],
                info_only=c["info_only"],
                max_level=policy.org_max(row, kind),
                hard_max=c["hard_max"],
                recommended_max=c["recommended_max"],
            )
            for kind, c in policy.CAPABILITIES.items()
        ],
        approvers=[
            ApproverOut(
                area=area,
                label=label,
                user_id=_uuid_or_none(((row.approvers or {}).get(area) or {}).get("user_id")),
                backup_id=_uuid_or_none(((row.approvers or {}).get(area) or {}).get("backup_id")),
            )
            for area, label in policy.AREAS.items()
        ],
        require_dismiss_reason=row.require_dismiss_reason,
        explain_recommendations=row.explain_recommendations,
        paused=row.paused,
        paused_by=row.paused_by,
        paused_at=row.paused_at,
    )


@policy_router.get("", response_model=PolicyOut)
async def get_policy(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Autonomy levels, the workspace maximum per capability, approvers and policies."""
    row = await agents.get_settings_row(session, tenant.tenant_id)
    await session.commit()
    return _policy_out(row)


@policy_router.put("", response_model=PolicyOut)
async def put_policy(
    body: PolicyIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    row = await service.update_policy(
        session,
        tenant.tenant_id,
        default_level=body.default_level,
        capability_max=dict(body.capability_max),
        approvers={
            area: {
                "user_id": str(a.user_id) if a.user_id else None,
                "backup_id": str(a.backup_id) if a.backup_id else None,
            }
            for area, a in body.approvers.items()
        },
        require_dismiss_reason=body.require_dismiss_reason,
        explain_recommendations=body.explain_recommendations,
        paused=body.paused,
        member_ids=await _member_ids(control, tenant.tenant_id),
        by=await _person(control, tenant.user_id),
    )
    return _policy_out(row)


class PauseIn(BaseModel):
    paused: bool


class PauseOut(BaseModel):
    paused: bool
    paused_by: str
    paused_at: datetime | None


@agents_router.post("/pause", response_model=PauseOut)
async def pause_agents(
    body: PauseIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """The master switch: while paused, no agent runs (automatically or with Run now)."""
    row = await service.set_paused(
        session, tenant.tenant_id, body.paused, by=await _person(control, tenant.user_id)
    )
    return PauseOut(paused=row.paused, paused_by=row.paused_by, paused_at=row.paused_at)


# ---------------------------------------------------------------- overview


class CapabilityOut(BaseModel):
    kind: str
    agent: str
    agent_label: str
    label: str
    description: str
    info_only: bool
    level: Level  # effective: the agent's choice capped by the workspace maximum
    agent_level: Level  # what the agent is set to (or the workspace default)
    overridden: bool  # the agent has its own level for this capability
    max_level: Level
    hard_max: Level


class StatOut(BaseModel):
    label: str
    value: str


class LatestOut(BaseModel):
    at: datetime
    title: str
    decision: Decision


class AgentCardOut(BaseModel):
    id: str
    label: str
    role: str
    enabled: bool
    status: Literal["paused", "needs_you", "active", "idle"]
    needs_you: int
    stats: list[StatOut]
    latest: LatestOut | None
    max_level: Level
    engine: EngineName


class OverviewOut(BaseModel):
    paused: bool
    paused_by: str
    paused_at: datetime | None
    agents_active: int
    actions_today: int
    no_person_today: int
    awaiting: int
    approved_30d: int
    dismissed_30d: int
    acceptance_rate_30d: float | None  # approved / (approved + dismissed); None without data
    capabilities: list[CapabilityOut]
    agents: list[AgentCardOut]
    can_manage: bool


def _capability_out(row: AISettings, kind: str) -> CapabilityOut:
    c = policy.CAPABILITIES[kind]
    return CapabilityOut(
        kind=kind,
        agent=c["agent"],
        agent_label=agents.AGENTS[c["agent"]]["label"],
        label=c["label"],
        description=c["description"],
        info_only=c["info_only"],
        level=policy.effective_level(row, kind),
        agent_level=policy.chosen_level(row, c["agent"], kind),
        overridden=kind in policy.agent_levels(row, c["agent"]),
        max_level=policy.org_max(row, kind),
        hard_max=c["hard_max"],
    )


async def _agent_stats(
    session: AsyncSession,
    t: uuid.UUID,
    row: AISettings,
    agent: str,
    mine: list[AgentSuggestion],
    today: datetime,
) -> list[StatOut]:
    from app.modules.fleet import service as fleet
    from app.modules.fleet.models import VehicleStatus

    now = utcnow()
    created_today = sum(1 for s in mine if s.created_at >= today)
    if agent == "dispatch":
        q = agents.unassigned_loads_query(t, now, row)
        watching = await session.scalar(select(func.count()).select_from(q.subquery())) or 0
        return [
            StatOut(label="Loads without a driver", value=str(watching)),
            StatOut(label="Suggestions today", value=str(created_today)),
        ]
    if agent == "customer":
        since = now - timedelta(days=30)
        emails = [s for s in mine if s.kind == "email_customer"]
        drafted = sum(1 for s in emails if s.created_at >= since)
        sent = sum(
            1
            for s in emails
            if s.status == SuggestionStatus.APPROVED and reporting.after(s.resolved_at, since)
        )
        return [
            StatOut(label="Emails drafted · 30 d", value=str(drafted)),
            StatOut(label="Emails sent · 30 d", value=str(sent)),
        ]
    if agent == "fleet":
        vehicles = [
            v for v in await fleet.list_vehicles(session, t) if v.status == VehicleStatus.IN_SERVICE
        ]
        docs = sum(
            (d.license_expires_on is not None) + (d.medical_expires_on is not None)
            for d in await fleet.list_drivers(session, t)
        )
        return [
            StatOut(label="Vehicles · documents watched", value=f"{len(vehicles)} · {docs}"),
            StatOut(label="Alerts today", value=str(created_today)),
        ]
    from app.modules.insights.api import collect_exceptions

    if agent == "route":
        from app.modules.routeplans.models import PlanStatus, RoutePlan

        local_today = (await agents.company_now(session, t)).date()
        plans = await session.scalar(
            select(func.count())
            .select_from(RoutePlan)
            .where(
                RoutePlan.tenant_id == t,
                RoutePlan.plan_date >= local_today,
                RoutePlan.plan_date <= local_today + timedelta(days=1),
                RoutePlan.status.in_((PlanStatus.DRAFT, PlanStatus.SCHEDULED)),
            )
        )
        return [
            StatOut(label="Routes today and tomorrow", value=str(plans or 0)),
            StatOut(label="Suggestions today", value=str(created_today)),
        ]
    week = now - timedelta(days=7)
    ex = await collect_exceptions(session, t)
    if agent == "exception":
        return [
            StatOut(label="Failed deliveries", value=str(ex.by_kind.get("failed_delivery", 0))),
            StatOut(label="Critical exceptions", value=str(ex.counts.critical)),
        ]
    posts = StatOut(label="Posts · 7 d", value=str(sum(1 for s in mine if s.created_at >= week)))
    if agent == "briefing":
        return [posts, StatOut(label="Open exceptions", value=str(ex.counts.all))]
    open_now = sum(1 for s in mine if s.status == SuggestionStatus.OPEN)
    return [posts, StatOut(label="Open now", value=str(open_now))]


@agents_router.get("/overview", response_model=OverviewOut)
async def agents_overview(
    tz: str = Query(default="UTC", max_length=60),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """The /agents page: what the agents did today, decisions over 30 days, policy and cards."""
    t = tenant.tenant_id
    row = await agents.get_settings_row(session, t)
    z = reporting.zone(tz)
    now = utcnow()
    today = reporting.day_start(z, now)
    since = now - timedelta(days=30)
    items = await reporting.recent(session, t, since)
    decided = [
        s for s in items if s.action and not s.automatic and reporting.after(s.resolved_at, since)
    ]
    approved = sum(1 for s in decided if s.status == SuggestionStatus.APPROVED)
    dismissed = sum(1 for s in decided if s.status == SuggestionStatus.DISMISSED)
    cards = []
    for a, meta in agents.AGENTS.items():
        mine = [s for s in items if s.agent == a]
        enabled = bool(agents.agent_config(row, a).get("enabled", True))
        needs = sum(1 for s in mine if s.status == SuggestionStatus.OPEN and s.action)
        last = mine[0] if mine else None  # newest first
        if row.paused or not enabled:
            status = "paused"
        elif needs:
            status = "needs_you"
        elif last and last.created_at >= now - timedelta(hours=24):
            status = "active"
        else:
            status = "idle"
        cards.append(
            AgentCardOut(
                id=a,
                label=meta["label"],
                role=meta["role"],
                enabled=enabled,
                status=status,
                needs_you=needs,
                stats=await _agent_stats(session, t, row, a, mine, today),
                latest=LatestOut(
                    at=last.created_at, title=last.title, decision=reporting.decision(last)
                )
                if last
                else None,
                max_level=policy.agent_max_level(row, a),
                engine=agents.effective_engine(row, a),
            )
        )
    todays = [s for s in items if s.created_at >= today]
    await session.commit()
    return OverviewOut(
        paused=row.paused,
        paused_by=row.paused_by,
        paused_at=row.paused_at,
        agents_active=0 if row.paused else sum(1 for c in cards if c.enabled),
        actions_today=len(todays),
        no_person_today=sum(1 for s in todays if reporting.no_person(s)),
        awaiting=sum(1 for s in items if s.status == SuggestionStatus.OPEN and s.action),
        approved_30d=approved,
        dismissed_30d=dismissed,
        acceptance_rate_30d=approved / (approved + dismissed) if approved + dismissed else None,
        capabilities=[_capability_out(row, k) for k in policy.CAPABILITIES],
        agents=cards,
        can_manage=tenant.role in ADMIN_ROLES,
    )


class BulkApproveIn(BaseModel):
    ids: list[uuid.UUID] = Field(min_length=1, max_length=100)


class BulkFailure(BaseModel):
    id: uuid.UUID
    title: str
    error: str


class BulkApproveOut(BaseModel):
    approved: int
    failed: list[BulkFailure]


@agents_router.post("/suggestions/approve-all", response_model=BulkApproveOut)
async def approve_all(
    body: BulkApproveIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Approves each suggestion in turn, as written. One failing doesn't stop the others."""
    t = tenant.tenant_id
    by = await _person(control, tenant.user_id)
    org = await control.get(Organization, t)
    company = org.name if org else "Lanewise"
    approved, failed = 0, []
    for sid in dict.fromkeys(body.ids):
        title = ""
        try:
            s = await service.get_suggestion(session, t, sid)
            title = s.title
            await service.approve(session, t, s, by=by, company=company)
            approved += 1
        except DomainError as exc:
            failed.append(BulkFailure(id=sid, title=title, error=exc.message))
    return BulkApproveOut(approved=approved, failed=failed)


# ---------------------------------------------------------------- activity log


class ActivityItemOut(BaseModel):
    id: uuid.UUID
    at: datetime
    agent: str
    agent_label: str
    kind: str
    title: str
    body: str
    ref: str
    href: str
    level: str
    status: SuggestionStatus
    decision: Decision
    decision_text: str
    resolved_by: str
    resolved_at: datetime | None
    dismiss_reason: str
    waiting_for: str


class ActivityCounts(BaseModel):
    all: int = 0
    automatic: int = 0
    approved: int = 0
    dismissed: int = 0
    waiting: int = 0
    expired: int = 0
    failed: int = 0


class ActivityOut(BaseModel):
    items: list[ActivityItemOut]
    total: int
    counts: ActivityCounts


def _activity_item(s: AgentSuggestion, names: dict[str, str]) -> ActivityItemOut:
    waiting = _waiting_for(s, names)
    return ActivityItemOut(
        id=s.id,
        at=s.created_at,
        agent=s.agent,
        agent_label=agents.AGENTS.get(s.agent, {}).get("label", s.agent),
        kind=s.kind,
        title=s.title,
        body=s.body,
        ref=s.ref,
        href=s.href,
        level=s.level,
        status=s.status,
        decision=reporting.decision(s),
        decision_text=reporting.decision_text(s, waiting),
        resolved_by=s.resolved_by,
        resolved_at=s.resolved_at,
        dismiss_reason=s.dismiss_reason,
        waiting_for=waiting,
    )


async def _activity(
    session: AsyncSession,
    control: AsyncSession,
    t: uuid.UUID,
    *,
    days: int,
    agent: str | None,
    decision: str | None,
    q: str,
    tz: str,
) -> tuple[list[ActivityItemOut], ActivityCounts]:
    z = reporting.zone(tz)
    since = reporting.day_start(z) if days == 1 else utcnow() - timedelta(days=days)
    stmt = select(AgentSuggestion).where(
        AgentSuggestion.tenant_id == t, AgentSuggestion.created_at >= since
    )
    if agent:
        stmt = stmt.where(AgentSuggestion.agent == agent)
    rows = [
        s
        for s in await session.scalars(stmt.order_by(AgentSuggestion.created_at.desc()))
        if not q or reporting.matches(s, q)
    ]
    counts = ActivityCounts(all=len(rows))
    for s in rows:
        d = reporting.decision(s)
        setattr(counts, d, getattr(counts, d) + 1)
    if decision:
        rows = [s for s in rows if reporting.decision(s) == decision]
    names = await _approver_names(control, await agents.get_settings_row(session, t))
    return [_activity_item(s, names) for s in rows], counts


@agents_router.get("/activity", response_model=ActivityOut)
async def agent_activity(
    days: int = Query(default=7, ge=1, le=90, description="1 = today in `tz`"),
    agent: AgentName | None = None,
    decision: Decision | None = None,
    q: str = Query(default="", max_length=80, description="Searches the title and reference"),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    tz: str = Query(default="UTC", max_length=60),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Every suggestion the agents made and what happened to it. `days=1` is today in `tz`."""
    items, counts = await _activity(
        session,
        control,
        tenant.tenant_id,
        days=days,
        agent=agent,
        decision=decision,
        q=q.strip(),
        tz=tz,
    )
    await session.commit()
    return ActivityOut(items=items[offset : offset + limit], total=len(items), counts=counts)


@agents_router.get("/activity/export", **file_route(CSV))
async def agent_activity_export(
    days: int = Query(default=30, ge=1, le=90),
    agent: AgentName | None = None,
    decision: Decision | None = None,
    q: str = Query(default="", max_length=80),
    tz: str = Query(default="UTC", max_length=60),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    items, _ = await _activity(
        session,
        control,
        tenant.tenant_id,
        days=days,
        agent=agent,
        decision=decision,
        q=q.strip(),
        tz=tz,
    )
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(
        ["time_utc", "agent", "action", "ref", "reason", "decision", "result", "decided_at_utc"]
    )
    for i in items:
        w.writerow(
            [
                i.at.isoformat(),
                i.agent_label,
                i.title,
                i.ref,
                i.body,
                i.decision_text,
                i.status,
                i.resolved_at.isoformat() if i.resolved_at else "",
            ]
        )
    record_event(
        session, tenant.tenant_id, "agent_activity.exported", "agents", {"rows": len(items)}
    )
    await session.commit()
    return Response(
        buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="lanewise-agent-activity.csv"'},
    )


# ---------------------------------------------------------------- one agent


class GuardrailOut(BaseModel):
    key: str
    label: str
    help: str
    kind: Literal["number", "time_range", "switch"]
    unit: str
    enabled: bool
    value: str
    default: str
    min: int | None = None
    max: int | None = None


class TodayOut(BaseModel):
    suggestions: int
    approved: int
    dismissed: int
    automatic: int
    pending: int
    oldest_pending_at: datetime | None


class DayOut(BaseModel):
    day: date
    automatic: int
    needed_approval: int


class AgentDetailOut(BaseModel):
    id: str
    label: str
    role: str
    mission: str
    enabled: bool
    paused: bool
    engine: EngineName  # what it uses on the next run
    engine_setting: AgentEngine  # default (follows the workspace) / rules / llm
    workspace_engine: EngineName
    model: str
    live_since: datetime | None
    default_level: Level
    today: TodayOut
    capabilities: list[CapabilityOut]
    days: list[DayOut]
    guardrails: list[GuardrailOut]
    recent: list[ActivityItemOut]
    can_manage: bool


class GuardrailIn(BaseModel):
    enabled: bool
    value: str = Field(max_length=20)


class AgentSettingsIn(BaseModel):
    enabled: bool = True
    engine: AgentEngine | None = Field(
        default=None, description="default follows the workspace engine; omit to keep"
    )
    levels: dict[str, Level] = Field(default_factory=dict)
    guardrails: dict[str, GuardrailIn] = Field(default_factory=dict)


class DryRunItem(BaseModel):
    agent: str
    kind: str
    title: str
    body: str
    impact: str
    ref: str
    href: str
    level: Level
    outcome: Literal["info", "ask", "auto", "held"]
    note: str


class DryRunOut(BaseModel):
    items: list[DryRunItem]
    already_open: int
    would_expire: int
    notes: list[str]
    engine_note: str


async def _agent_detail(
    session: AsyncSession,
    control: AsyncSession,
    tenant: TenantContext,
    agent: str,
    tz: str,
) -> AgentDetailOut:
    t = tenant.tenant_id
    row = await agents.get_settings_row(session, t)
    z = reporting.zone(tz)
    now = utcnow()
    today = reporting.day_start(z, now)
    items = await reporting.recent(session, t, now - timedelta(days=31), agent)
    names = await _approver_names(control, row)
    pending = [s for s in items if s.status == SuggestionStatus.OPEN and s.action]
    todays = [s for s in items if s.created_at >= today]
    decided_today = [s for s in items if not s.automatic and reporting.after(s.resolved_at, today)]
    resolved = [s for s in items if s.status != SuggestionStatus.OPEN or reporting.no_person(s)]
    resolved.sort(key=lambda s: s.resolved_at or s.created_at, reverse=True)
    live_since = await session.scalar(
        select(func.min(AgentSuggestion.created_at)).where(
            AgentSuggestion.tenant_id == t, AgentSuggestion.agent == agent
        )
    )
    engine = agents.effective_engine(row, agent)
    await session.commit()
    meta = agents.AGENTS[agent]
    return AgentDetailOut(
        id=agent,
        label=meta["label"],
        role=meta["role"],
        mission=meta["mission"],
        enabled=bool(agents.agent_config(row, agent).get("enabled", True)),
        paused=row.paused,
        engine=engine,
        engine_setting=agents.agent_config(row, agent).get("engine") or "default",
        workspace_engine=row.engine if row.engine in ("rules", "llm") else "rules",
        model=row.model if engine == "llm" else "",
        live_since=live_since,
        default_level=row.default_level if row.default_level in policy.LEVELS else "approve_first",
        today=TodayOut(
            suggestions=len(todays),
            approved=sum(1 for s in decided_today if s.status == SuggestionStatus.APPROVED),
            dismissed=sum(1 for s in decided_today if s.status == SuggestionStatus.DISMISSED),
            automatic=sum(1 for s in todays if reporting.no_person(s)),
            pending=len(pending),
            oldest_pending_at=min((s.created_at for s in pending), default=None),
        ),
        capabilities=[_capability_out(row, k) for k in policy.kinds_for(agent)],
        days=[
            DayOut(day=d, automatic=a, needed_approval=n) for d, a, n in reporting.per_day(items, z)
        ],
        guardrails=[GuardrailOut(**g) for g in policy.guardrails_out(row, agent)],
        recent=[_activity_item(s, names) for s in resolved[:8]],
        can_manage=tenant.role in ADMIN_ROLES,
    )


@agents_router.get("/{agent}", response_model=AgentDetailOut)
async def agent_detail(
    agent: AgentName,
    tz: str = Query(default="UTC", max_length=60),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """One agent: today's numbers, capabilities and levels, 30 days of actions, guardrails."""
    return await _agent_detail(session, control, tenant, agent, tz)


@agents_router.put("/{agent}", response_model=AgentDetailOut)
async def put_agent(
    agent: AgentName,
    body: AgentSettingsIn,
    tz: str = Query(default="UTC", max_length=60),
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Turns the agent on or off and sets its levels (at most the workspace maximum; leave a
    capability out to follow the workspace default) and guardrails."""
    await service.update_agent(
        session,
        tenant.tenant_id,
        agent,
        enabled=body.enabled,
        levels=dict(body.levels),
        guardrails={k: v.model_dump() for k, v in body.guardrails.items()},
        by=await _person(control, tenant.user_id),
        engine=body.engine,
    )
    return await _agent_detail(session, control, tenant, agent, tz)


@agents_router.post("/{agent}/test-run", response_model=DryRunOut)
async def test_run_agent(
    agent: AgentName,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """What the agent would suggest right now, with today's levels and guardrails. Nothing is
    saved or sent, and the LLM isn't called: the text is the rules engine's."""
    from app.modules.workspace.service import customer_identity

    org = await control.get(Organization, tenant.tenant_id)
    sender, _ = await customer_identity(session, tenant.tenant_id, org.name if org else "Lanewise")
    row = await agents.get_settings_row(session, tenant.tenant_id)
    uses_llm = agents.effective_engine(row, agent) == "llm"
    r = await agents.run(session, tenant.tenant_id, sender, only=agent, dry_run=True)
    return DryRunOut(
        items=[DryRunItem(**p) for p in r.preview],
        already_open=r.already_open,
        would_expire=r.expired,
        notes=r.notes,
        engine_note="A test run uses the rules engine's wording; a real run asks the LLM."
        if uses_llm
        else "",
    )
