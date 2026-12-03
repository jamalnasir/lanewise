"""Exception rules: when the exceptions list opens a case, and how severe it is.

Every rule is a trigger the data can check (a failed delivery, a load N minutes late, no driver
N hours before pickup...), an optional threshold and a severity. The exceptions list evaluates
them live, so a saved change shows straight away. What happens next comes from the agent that
owns the trigger (rebook, update the customer, suggest a driver...) at that agent's autonomy
level, which is set on the agent's page, not here.

A company that never saved rules uses DEFAULT_RULES, which match the built-in behaviour.
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import DomainError
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.identity.models import OPERATOR_ROLES
from app.modules.insights.models import ExceptionRule

Severity = Literal["critical", "high", "medium", "low"]


# unit: "min" = at least N minutes; "h_before" = within N hours of pickup.
TRIGGERS: dict[str, dict[str, Any]] = {
    "failed_delivery": {
        "when": "A delivery fails",
        "icon": "alert",
        "action": ("exception", "rebook_delivery", "offer the next operating day"),
    },
    "late": {
        "when": "A load runs {n}+ min late",
        "unit": "min",
        "min": 1,
        "max": 720,
        "default": 30,
        "icon": "clock",
        "action": ("customer", "email_customer", "draft an update to the customer"),
    },
    "at_risk_high": {
        "when": "ETA risk turns high",
        "icon": "gauge",
        "action": None,
    },
    "at_risk_medium": {
        "when": "ETA risk turns medium",
        "icon": "gauge",
        "action": None,
    },
    "unassigned": {
        "when": "No driver within {n} h of pickup",
        "unit": "h_before",
        "min": 1,
        "max": 168,
        "default": 24,
        "icon": "steering",
        "action": ("dispatch", "assign_driver", "suggest a driver and truck"),
    },
    "vehicle_overdue": {
        "when": "A truck's service is overdue or it's out of service",
        "icon": "truck",
        "action": ("fleet", "vehicle_in_shop", "book it into the shop"),
    },
    "vehicle_due": {
        "when": "A truck's service, papers or fuel need attention",
        "icon": "truck",
        "action": ("fleet", "vehicle_in_shop", "book it into the shop"),
    },
    "document_expired": {
        "when": "A driver's licence or medical card has expired",
        "icon": "id",
        "action": ("fleet", "driver_document", "remind the driver"),
    },
    "document_expiring": {
        "when": "A driver's licence or medical card is about to expire",
        "icon": "id",
        "action": ("fleet", "driver_document", "remind the driver"),
    },
    "store_sync": {
        "when": "A store stops syncing orders",
        "icon": "store",
        "action": None,
    },
    "tracking_not_sent": {
        "when": "Tracking can't be sent to the store",
        "icon": "store",
        "action": None,
    },
    "return_requested": {
        "when": "A buyer asks for a return",
        "icon": "return",
        "action": None,
    },
    "temperature": {
        "when": "A sensor reads outside a shipment's temperature range",
        "icon": "thermometer",
        "action": None,
    },
}

DEFAULT_RULES: list[tuple[str, int | None, Severity]] = [
    ("failed_delivery", None, "critical"),
    ("late", 30, "high"),
    ("late", 1, "medium"),
    ("at_risk_high", None, "high"),
    ("at_risk_medium", None, "medium"),
    ("unassigned", 24, "medium"),
    ("vehicle_overdue", None, "high"),
    ("vehicle_due", None, "medium"),
    ("document_expired", None, "high"),
    ("document_expiring", None, "low"),
    ("store_sync", None, "high"),
    ("tracking_not_sent", None, "high"),
    ("return_requested", None, "low"),
    ("temperature", None, "critical"),
]
# When built-in triggers arrived, for companies whose rules were saved before then.
TRIGGER_ADDED = {"temperature": datetime(2026, 12, 3, tzinfo=UTC)}


@dataclass(frozen=True)
class Rule:
    trigger: str
    threshold: int | None
    severity: str
    enabled: bool = True
    id: uuid.UUID | None = None


def when_text(trigger: str, threshold: int | None) -> str:
    return TRIGGERS[trigger]["when"].replace("{n}", str(threshold or 0))


async def load_rules(session: AsyncSession, tenant_id: uuid.UUID) -> list[Rule]:
    rows = list(
        await session.scalars(
            select(ExceptionRule)
            .where(ExceptionRule.tenant_id == tenant_id)
            .order_by(ExceptionRule.position)
        )
    )
    if not rows:
        return [Rule(t, n, s) for t, n, s in DEFAULT_RULES]
    saved = [
        Rule(r.trigger, r.threshold, r.severity, r.enabled, r.id)
        for r in rows
        if r.trigger in TRIGGERS
    ]
    # A trigger added after the company last saved its rules works with its default until they
    # change it; one they removed since stays removed.
    have = {r.trigger for r in saved}
    saved_at = max(r.created_at for r in rows)
    return saved + [
        Rule(t, n, s)
        for t, n, s in DEFAULT_RULES
        if t not in have and t in TRIGGER_ADDED and saved_at < TRIGGER_ADDED[t]
    ]


class Rules:
    """Answers "does this open an exception, and how severe is it?" from a company's rules."""

    def __init__(self, rules: list[Rule]):
        self.on: dict[str, list[Rule]] = {}
        for r in rules:
            if r.enabled:
                self.on.setdefault(r.trigger, []).append(r)

    def severity(self, trigger: str, value: float | None = None) -> str | None:
        rules = self.on.get(trigger, [])
        unit = TRIGGERS[trigger].get("unit")
        if not unit:
            return min((r.severity for r in rules), key=_rank, default=None)
        if value is None:
            return None
        if unit == "min":  # the highest threshold reached wins
            hit = [r for r in rules if value >= (r.threshold or 0)]
            best = max(hit, key=lambda r: r.threshold or 0, default=None)
        else:  # h_before: the tightest window that contains it wins
            hit = [r for r in rules if value <= (r.threshold or 0)]
            best = min(hit, key=lambda r: r.threshold or 0, default=None)
        return best.severity if best else None


def _rank(severity: str) -> int:
    return ["critical", "high", "medium", "low"].index(severity)


# ---------------------------------------------------------------- API

router = APIRouter(prefix="/v1/exception-rules", tags=["insights"])
operators_only = require_role(OPERATOR_ROLES)

MODE_LABEL = {
    "observe": "Watch only",
    "recommend": "Suggest",
    "draft": "Draft",
    "approve_first": "Ask first",
    "autonomous": "Automatic",
}


class TriggerOut(BaseModel):
    key: str
    when: str
    unit: str | None
    min: int | None
    max: int | None
    default: int | None
    icon: str
    action: str
    agent: str
    agent_label: str
    mode: str
    mode_label: str


class RuleOut(BaseModel):
    id: uuid.UUID | None
    trigger: str
    threshold: int | None
    severity: Severity
    enabled: bool
    when: str
    action: str  # what the owning agent does next, "" = flag only
    agent: str
    agent_label: str
    mode: str  # observe..autonomous, "off" (agent switched off) or "" (no agent action)
    mode_label: str
    icon: str


class SuggestedOut(BaseModel):
    trigger: str
    threshold: int | None
    severity: Severity
    when: str
    action: str
    source_ref: str
    reason: str


class RulesOut(BaseModel):
    rules: list[RuleOut]
    suggested: list[SuggestedOut]
    triggers: list[TriggerOut]
    saved: bool  # False = the built-in defaults


class RuleIn(BaseModel):
    trigger: str
    threshold: int | None = None
    severity: Severity
    enabled: bool = True

    @model_validator(mode="after")
    def check(self) -> "RuleIn":
        spec = TRIGGERS.get(self.trigger)
        if spec is None:
            raise ValueError(f"Unknown trigger {self.trigger}")
        if spec.get("unit"):
            if self.threshold is None or not spec["min"] <= self.threshold <= spec["max"]:
                raise ValueError(
                    f"{self.trigger}: threshold must be {spec['min']} to {spec['max']}"
                )
        else:
            self.threshold = None
        return self


class RulesIn(BaseModel):
    rules: list[RuleIn] = Field(max_length=60)


def _action(trigger: str) -> tuple[str, str, str]:
    a = TRIGGERS[trigger]["action"]
    return a if a else ("", "", "")


async def _out(session: AsyncSession, t: uuid.UUID, rules: list[Rule], saved: bool) -> RulesOut:
    # Imported here: the AI module reads the exceptions list, which reads these rules.
    from app.modules.ai import policy
    from app.modules.ai.agents import AGENTS, get_settings_row
    from app.modules.insights.api import collect_exceptions

    row = await get_settings_row(session, t)

    def mode(agent: str, kind: str) -> str:
        if not agent:
            return ""
        if row.paused or not ((row.agents or {}).get(agent) or {}).get("enabled", True):
            return "off"
        return policy.effective_level(row, kind)

    def mode_label(m: str) -> str:
        return "Agent off" if m == "off" else MODE_LABEL.get(m, "Flag only")

    # The agents act on their own guardrails; a rule looser than them only flags the exception.
    late_on, late_min = policy.guardrail(row, "customer", "late_minutes")
    ahead_on, ahead_h = policy.guardrail(row, "dispatch", "lookahead_hours")

    out = []
    for r in rules:
        agent, kind, action = _action(r.trigger)
        if r.trigger == "late" and (not late_on or (r.threshold or 0) < int(late_min)):
            agent, kind = "", ""
            action = (
                f"flag it (customer updates start at {late_min}+ min)"
                if late_on
                else "flag it (customer updates are off for late loads)"
            )
        elif r.trigger == "unassigned" and ahead_on and (r.threshold or 0) > int(ahead_h):
            action += f" once it's within {ahead_h} h"
        m = mode(agent, kind)
        out.append(
            RuleOut(
                id=r.id,
                trigger=r.trigger,
                threshold=r.threshold,
                severity=r.severity,  # type: ignore[arg-type]
                enabled=r.enabled,
                when=when_text(r.trigger, r.threshold),
                action=action,
                agent=agent,
                agent_label=AGENTS.get(agent, {}).get("label", "") if agent else "",
                mode=m,
                mode_label=mode_label(m),
                icon=TRIGGERS[r.trigger]["icon"],
            )
        )

    # Suggestions come from today's data: a rule the open exceptions show is missing.
    suggested: list[SuggestedOut] = []
    ex = await collect_exceptions(session, t)
    on = Rules(rules).on
    late = sorted(
        (e for e in ex.items if e.kind == "late" and e.delay_minutes),
        key=lambda e: -(e.delay_minutes or 0),
    )
    if late and late[0].delay_minutes >= 60:
        if not any((r.threshold or 0) >= 60 for r in on.get("late", [])):
            suggested.append(
                SuggestedOut(
                    trigger="late",
                    threshold=60,
                    severity="critical",
                    when=when_text("late", 60),
                    action=_action("late")[2],
                    source_ref=late[0].ref,
                    reason=f"{late[0].ref} is {late[0].delay_minutes} min late and is only "
                    "rated by the 30-minute rule.",
                )
            )
    soon = [e for e in ex.items if e.kind == "unassigned" and e.hours_to_pickup is not None]
    soon = [e for e in soon if e.hours_to_pickup <= 4]
    if soon and not any((r.threshold or 99) <= 4 for r in on.get("unassigned", [])):
        suggested.append(
            SuggestedOut(
                trigger="unassigned",
                threshold=4,
                severity="high",
                when=when_text("unassigned", 4),
                action=_action("unassigned")[2],
                source_ref=soon[0].ref,
                reason=f"{soon[0].ref} picks up in under 4 hours with no driver.",
            )
        )
    have = {r.trigger for r in rules}
    for trigger, threshold, severity in DEFAULT_RULES:
        if trigger not in have and not any(s.trigger == trigger for s in suggested):
            suggested.append(
                SuggestedOut(
                    trigger=trigger,
                    threshold=threshold,
                    severity=severity,
                    when=when_text(trigger, threshold),
                    action=_action(trigger)[2],
                    source_ref="",
                    reason="A built-in rule that isn't in your list.",
                )
            )

    return RulesOut(
        rules=out,
        suggested=suggested,
        triggers=[
            TriggerOut(
                key=k,
                when=spec["when"],
                unit=spec.get("unit"),
                min=spec.get("min"),
                max=spec.get("max"),
                default=spec.get("default"),
                icon=spec["icon"],
                action=_action(k)[2],
                agent=_action(k)[0],
                agent_label=AGENTS.get(_action(k)[0], {}).get("label", ""),
                mode=mode(*_action(k)[:2]),
                mode_label=mode_label(mode(*_action(k)[:2])),
            )
            for k, spec in TRIGGERS.items()
        ],
        saved=saved,
    )


@router.get("", response_model=RulesOut)
async def get_rules(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    t = tenant.tenant_id
    rules = await load_rules(session, t)
    out = await _out(session, t, rules, saved=any(r.id for r in rules))
    await session.commit()  # get_settings_row may have created the settings row
    return out


@router.put("", response_model=RulesOut, dependencies=[Depends(operators_only)])
async def save_rules(
    body: RulesIn,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    if not body.rules:
        raise DomainError("Keep at least one rule; switch rules off instead.")
    keys = [(r.trigger, r.threshold) for r in body.rules]
    if len(set(keys)) != len(keys):
        raise DomainError("Two rules have the same condition.")
    t = tenant.tenant_id
    await session.execute(delete(ExceptionRule).where(ExceptionRule.tenant_id == t))
    for i, r in enumerate(body.rules):
        session.add(
            ExceptionRule(
                tenant_id=t,
                trigger=r.trigger,
                threshold=r.threshold,
                severity=r.severity,
                enabled=r.enabled,
                position=i,
            )
        )
    await session.flush()
    rules = await load_rules(session, t)
    out = await _out(session, t, rules, saved=True)
    await session.commit()
    return out
