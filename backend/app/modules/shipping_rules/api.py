"""Shipping rules API (Settings › Shipping rules).

Everyone who ships can read the rules and see which one a shipment matches; owners, admins and
operations managers change them. Rules are checked top to bottom, first match wins.
"""

import uuid
from typing import Any, Literal

from fastapi import APIRouter, Depends, Response, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.core.tenancy import TenantContext, get_tenant_session, require_role
from app.modules.carrier_gateway.adapters.mock import default_mock_carriers
from app.modules.carriers import service as carriers
from app.modules.identity.models import ADMIN_ROLES, OPERATOR_ROLES, Role
from app.modules.shipments import service as shipments
from app.modules.shipping_rules import engine
from app.modules.shipping_rules.models import ShippingRule
from app.modules.shipping_rules.service import (
    REAL_CARRIERS,
    customer_names,
    list_rules,
    summary,
)

router = APIRouter(prefix="/v1/shipping-rules", tags=["shipping rules"])
readers = require_role(OPERATOR_ROLES)
editors = require_role(ADMIN_ROLES | {Role.OPERATIONS_MANAGER})
MAX_RULES = 50
MAX_CONDITIONS = 10


class ShippingRuleConditionIn(BaseModel):
    field: str
    op: str
    value: float | bool | str | list[str]

    @model_validator(mode="after")
    def check(self) -> "ShippingRuleConditionIn":
        meta = engine.FIELDS.get(self.field)
        if meta is None:
            raise ValueError(f"Unknown condition field: {self.field}")
        if self.op not in engine.OPS[meta["kind"]]:
            raise ValueError(f"'{self.op}' doesn't apply to {meta['label']}")
        kind = meta["kind"]
        if kind == "number" and (
            isinstance(self.value, bool) or not isinstance(self.value, float | int)
        ):
            raise ValueError(f"{meta['label']} needs a number")
        if kind == "bool" and not isinstance(self.value, bool):
            raise ValueError(f"{meta['label']} needs yes or no")
        if kind in ("text", "customer"):
            values = self.value if isinstance(self.value, list) else [self.value]
            if not values or not all(isinstance(v, str) and v.strip() for v in values):
                raise ValueError(f"{meta['label']} needs a value")
            if len(values) > 100:
                raise ValueError("Up to 100 values per condition")
        return self


class ShippingRuleActionIn(BaseModel):
    select: Literal["cheapest", "fastest", "service"] = "cheapest"
    carriers: list[str] = Field(default_factory=list, max_length=10)
    max_transit_days: int | None = Field(default=None, ge=1, le=30)
    carrier: str = ""
    service_code: str = Field(default="", max_length=40)

    @model_validator(mode="after")
    def check(self) -> "ShippingRuleActionIn":
        self.carriers = sorted({c.strip().lower() for c in self.carriers if c.strip()})
        if self.select == "service" and not (self.carrier and self.service_code):
            raise ValueError("Choose the carrier and service to use")
        self.carrier = self.carrier.strip().lower()
        return self


class ShippingRuleIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    enabled: bool = True
    conditions: list[ShippingRuleConditionIn] = Field(
        default_factory=list, max_length=MAX_CONDITIONS
    )
    action: ShippingRuleActionIn


class ShippingRulePatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    enabled: bool | None = None
    conditions: list[ShippingRuleConditionIn] | None = Field(
        default=None, max_length=MAX_CONDITIONS
    )
    action: ShippingRuleActionIn | None = None


class ShippingRuleOut(BaseModel):
    id: uuid.UUID
    name: str
    position: int
    enabled: bool
    conditions: list[dict[str, Any]]
    action: dict[str, Any]
    summary: str  # "When weight at least 150 lb and … → pick the cheapest quote from UPS"


class ShippingRuleServiceOut(BaseModel):
    code: str
    name: str


class ShippingRuleCarrierOut(BaseModel):
    code: str
    name: str
    connected: bool  # the company has an account for it (or it's a local test carrier)
    test: bool
    services: list[ShippingRuleServiceOut]


class ShippingRuleCatalogOut(BaseModel):
    fields: list[dict[str, Any]]
    ops: dict[str, dict[str, str]]
    selects: dict[str, str]
    carriers: list[ShippingRuleCarrierOut]


class ShippingRuleReorderIn(BaseModel):
    ids: list[uuid.UUID] = Field(min_length=1, max_length=MAX_RULES)


class ShippingRulePreviewIn(BaseModel):
    shipment_id: uuid.UUID


class ShippingRuleCheckOut(BaseModel):
    text: str
    ok: bool


class ShippingRulePreviewItem(BaseModel):
    id: uuid.UUID
    name: str
    enabled: bool
    matched: bool
    checks: list[ShippingRuleCheckOut]


class ShippingRulePreviewOut(BaseModel):
    shipment_number: str
    matched: ShippingRulePreviewItem | None
    rules: list[ShippingRulePreviewItem]


def out(r: ShippingRule, names: dict[str, str]) -> ShippingRuleOut:
    return ShippingRuleOut(
        id=r.id,
        name=r.name,
        position=r.position,
        enabled=r.enabled,
        conditions=r.conditions or [],
        action=r.action or {},
        summary=summary(r, names),
    )


async def _get(session: AsyncSession, t: uuid.UUID, rid: uuid.UUID) -> ShippingRule:
    r = await session.scalar(
        select(ShippingRule).where(ShippingRule.tenant_id == t, ShippingRule.id == rid)
    )
    if r is None:
        raise NotFound("Shipping rule not found")
    return r


def _dump_conditions(cs: list[ShippingRuleConditionIn]) -> list[dict[str, Any]]:
    out_ = []
    for c in cs:
        v = c.value
        if engine.FIELDS[c.field]["kind"] == "number":
            v = float(v)
        elif isinstance(v, list):
            v = [x.strip() for x in v]
        elif isinstance(v, str):
            v = v.strip()
        out_.append({"field": c.field, "op": c.op, "value": v})
    return out_


def _dump_action(a: ShippingRuleActionIn) -> dict[str, Any]:
    d: dict[str, Any] = {"select": a.select}
    if a.carriers:
        d["carriers"] = a.carriers
    if a.max_transit_days:
        d["max_transit_days"] = a.max_transit_days
    if a.select == "service":
        d["carrier"], d["service_code"] = a.carrier, a.service_code.strip()
    return d


@router.get("/catalog", response_model=ShippingRuleCatalogOut)
async def catalog(
    tenant: TenantContext = Depends(readers),
    session: AsyncSession = Depends(get_tenant_session),
):
    connected = {str(a.carrier) for a in await carriers.list_accounts(session, tenant.tenant_id)}
    out_carriers = [
        ShippingRuleCarrierOut(
            code=code,
            name=name,
            connected=code in connected,
            test=False,
            services=[ShippingRuleServiceOut(code=k, name=v) for k, v in services.items()],
        )
        for code, (name, services) in REAL_CARRIERS.items()
    ]
    if carriers.test_carriers_enabled():
        out_carriers += [
            ShippingRuleCarrierOut(
                code=m.code,
                name=m.name,
                connected=True,
                test=True,
                services=[ShippingRuleServiceOut(code=s, name=s) for s in m._services],
            )
            for m in default_mock_carriers()
        ]
    return ShippingRuleCatalogOut(
        fields=[{"field": k, **v} for k, v in engine.FIELDS.items()],
        ops=engine.OPS,
        selects=engine.SELECT,
        carriers=out_carriers,
    )


@router.get("", response_model=list[ShippingRuleOut])
async def get_rules(
    tenant: TenantContext = Depends(readers),
    session: AsyncSession = Depends(get_tenant_session),
):
    rules = await list_rules(session, tenant.tenant_id)
    names = await customer_names(session, tenant.tenant_id, rules)
    return [out(r, names) for r in rules]


@router.post("", response_model=ShippingRuleOut, status_code=status.HTTP_201_CREATED)
async def create_rule(
    body: ShippingRuleIn,
    tenant: TenantContext = Depends(editors),
    session: AsyncSession = Depends(get_tenant_session),
):
    t = tenant.tenant_id
    count = await session.scalar(select(func.count()).where(ShippingRule.tenant_id == t)) or 0
    if count >= MAX_RULES:
        raise DomainError(f"Up to {MAX_RULES} shipping rules per workspace")
    top = await session.scalar(
        select(func.max(ShippingRule.position)).where(ShippingRule.tenant_id == t)
    )
    r = ShippingRule(
        tenant_id=t,
        name=body.name.strip(),
        enabled=body.enabled,
        position=(top or 0) + 1,
        conditions=_dump_conditions(body.conditions),
        action=_dump_action(body.action),
    )
    session.add(r)
    record_event(session, t, "shipping_rule.created", str(r.id), {"name": r.name})
    await session.commit()
    return out(r, await customer_names(session, t, [r]))


@router.patch("/{rule_id}", response_model=ShippingRuleOut)
async def update_rule(
    rule_id: uuid.UUID,
    body: ShippingRulePatch,
    tenant: TenantContext = Depends(editors),
    session: AsyncSession = Depends(get_tenant_session),
):
    t = tenant.tenant_id
    r = await _get(session, t, rule_id)
    changed = body.model_dump(exclude_unset=True)
    if body.name is not None:
        r.name = body.name.strip()
    if body.enabled is not None:
        r.enabled = body.enabled
    if body.conditions is not None:
        r.conditions = _dump_conditions(body.conditions)
    if body.action is not None:
        r.action = _dump_action(body.action)
    record_event(
        session, t, "shipping_rule.updated", str(r.id), {"name": r.name, "fields": list(changed)}
    )
    await session.commit()
    return out(r, await customer_names(session, t, [r]))


@router.delete("/{rule_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_rule(
    rule_id: uuid.UUID,
    tenant: TenantContext = Depends(editors),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    r = await _get(session, tenant.tenant_id, rule_id)
    await session.delete(r)
    record_event(session, tenant.tenant_id, "shipping_rule.deleted", str(rule_id), {"name": r.name})
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/reorder", response_model=list[ShippingRuleOut])
async def reorder(
    body: ShippingRuleReorderIn,
    tenant: TenantContext = Depends(editors),
    session: AsyncSession = Depends(get_tenant_session),
):
    t = tenant.tenant_id
    rules = await list_rules(session, t)
    by_id = {r.id: r for r in rules}
    if set(body.ids) != set(by_id) or len(body.ids) != len(by_id):
        raise DomainError("Send every rule's id once, in the new order")
    for i, rid in enumerate(body.ids, start=1):
        by_id[rid].position = i
    record_event(session, t, "shipping_rule.reordered", "", {"count": len(body.ids)})
    await session.commit()
    rules = sorted(rules, key=lambda r: r.position)
    names = await customer_names(session, t, rules)
    return [out(r, names) for r in rules]


@router.post("/preview", response_model=ShippingRulePreviewOut)
async def preview(
    body: ShippingRulePreviewIn,
    tenant: TenantContext = Depends(readers),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Which rule a shipment matches, condition by condition, without asking any carrier."""
    t = tenant.tenant_id
    s = await shipments.get_shipment(session, t, body.shipment_id)
    rules = await list_rules(session, t)
    names = await customer_names(session, t, rules)
    f = engine.facts(s)
    checked: list[ShippingRulePreviewItem] = []
    matched: ShippingRulePreviewItem | None = None
    for r in rules:
        checks = [
            ShippingRuleCheckOut(
                text=engine.describe_condition(c, names), ok=engine.condition_matches(c, f)
            )
            for c in r.conditions or []
        ]
        hit = r.enabled and all(c.ok for c in checks)
        item = ShippingRulePreviewItem(
            id=r.id, name=r.name, enabled=r.enabled, matched=hit and matched is None, checks=checks
        )
        if item.matched:
            matched = item
        checked.append(item)
    return ShippingRulePreviewOut(shipment_number=s.number, matched=matched, rules=checked)
