"""Predictions API: the company's models and how well they did, training on demand, the
late-delivery cost used to compare quotes, and address checks."""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.identity.models import ADMIN_ROLES
from app.modules.predictions import addresses, scoring, training
from app.modules.predictions import features as F
from app.modules.predictions.models import MlModel, ModelKind, PredictionSettings
from app.modules.shipments import service as shipments

admin_only = require_role(ADMIN_ROLES)
router = APIRouter(prefix="/v1/predictions", tags=["predictions"])
shipment_router = APIRouter(prefix="/v1/shipments", tags=["predictions"])


class ModelOut(BaseModel):
    kind: ModelKind
    version: int
    trained_at: datetime
    samples: int = Field(description="Delivered shipments it learned from")
    tested_on: int = Field(description="Newest shipments held back to test it on")
    metrics: dict[str, Any]
    baseline: dict[str, Any] = Field(description="What it had to beat, on the same shipments")
    active: bool
    note: str


class ModelsOut(BaseModel):
    models: list[ModelOut] = Field(
        description="Newest first; the newest active one of each kind is used"
    )
    history: int = Field(description="Delivered shipments available to learn from")
    min_history: int
    late_cost: Decimal | None


class TrainOut(BaseModel):
    history: int
    trained: list[ModelOut]
    note: str
    shipments_scored: int


class SettingsIn(BaseModel):
    late_cost: Decimal | None = Field(
        default=None, ge=0, le=100_000, description="USD; null: compare quotes by price only"
    )


class AddressIn(BaseModel):
    line1: str = Field(min_length=1, max_length=160)
    line2: str = Field(default="", max_length=160)
    city: str = Field(min_length=1, max_length=120)
    region: str = Field(default="", max_length=40)
    postal_code: str = Field(default="", max_length=20)
    country: str = Field(default="US", min_length=2, max_length=2)


class FindingOut(BaseModel):
    code: str = Field(description="zip_city, missing_zip, missing_unit, failed or near_match")
    severity: str
    message: str
    suggestion: dict[str, str]


class AddressCheckOut(BaseModel):
    risk: str = Field(description="low, medium or high")
    findings: list[FindingOut]
    delivered_here: int
    failed_here: int


def _model_out(m: MlModel) -> ModelOut:
    return ModelOut(
        kind=m.kind,
        version=m.version,
        trained_at=m.trained_at,
        samples=m.samples,
        tested_on=m.tested_on,
        metrics=m.metrics,
        baseline=m.baseline,
        active=m.active,
        note=m.note,
    )


def _check_out(c: addresses.AddressCheck) -> AddressCheckOut:
    return AddressCheckOut(
        risk=c.risk,
        findings=[
            FindingOut(code=f.code, severity=f.severity, message=f.message, suggestion=f.suggestion)
            for f in c.findings
        ],
        delivered_here=c.delivered_here,
        failed_here=c.failed_here,
    )


@router.get("/models", response_model=ModelsOut)
async def list_models(
    tenant: TenantContext = Depends(get_tenant), session: AsyncSession = Depends(get_tenant_session)
):
    t = tenant.tenant_id
    rows = await session.scalars(
        select(MlModel)
        .where(MlModel.tenant_id == t)
        .order_by(MlModel.trained_at.desc(), MlModel.kind)
        .limit(20)
    )
    return ModelsOut(
        models=[_model_out(m) for m in rows],
        history=len(await F.history(session, t)),
        min_history=training.MIN_EXAMPLES,
        late_cost=await scoring.late_cost(session, t),
    )


@router.post("/train", response_model=TrainOut)
async def train_now(
    tenant: TenantContext = Depends(admin_only), session: AsyncSession = Depends(get_tenant_session)
):
    """Train new versions on everything delivered so far, then update active shipments."""
    r = await training.train(session, tenant.tenant_id)
    scored = await scoring.score_shipments(session, tenant.tenant_id)
    return TrainOut(
        history=r.examples,
        trained=[_model_out(m) for m in r.models],
        note=r.note,
        shipments_scored=scored,
    )


@router.put("/settings", response_model=ModelsOut)
async def update_settings(
    body: SettingsIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    t = tenant.tenant_id
    row = await session.scalar(select(PredictionSettings).where(PredictionSettings.tenant_id == t))
    if row is None:
        row = PredictionSettings(tenant_id=t)
        session.add(row)
    row.late_cost = body.late_cost
    await session.commit()
    return await list_models(tenant, session)


@router.post("/address-check", response_model=AddressCheckOut)
async def check_address(
    body: AddressIn,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Checks an address against the company's own delivery history."""
    c = await addresses.check(session, tenant.tenant_id, **body.model_dump())
    return _check_out(c)


class RiskReasonOut(BaseModel):
    kind: str = Field(description="now: happening to this load; history: loads like it before")
    text: str
    late_pct: float | None = Field(description="history: how many such deliveries were late, %")
    deliveries: int | None = Field(description="history: how many such deliveries there were")


class RiskReasonsOut(BaseModel):
    reasons: list[RiskReasonOut]
    overall_late_pct: float | None = Field(description="The company's late rate, %")
    deliveries: int = Field(description="Delivered shipments looked at")


@shipment_router.get("/{shipment_id}/risk-reasons", response_model=RiskReasonsOut)
async def shipment_risk_reasons(
    shipment_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Why the shipment may be late: what is happening to it now (a sensor excursion, a
    reported problem, an ETA past the window), and what the company's own delivered shipments
    say about loads like it (its window length, lane, pickup time, equipment and customer),
    where those were clearly late more often than usual."""
    from app.modules.crm.queries import customer_names
    from app.modules.predictions import reasons as why
    from app.modules.workspace.notify import company_zone
    from app.modules.workspace.service import get_profile

    s = await shipments.get_shipment(session, tenant.tenant_id, shipment_id)
    zone = company_zone(await get_profile(session, tenant.tenant_id))
    name = (await customer_names(session, tenant.tenant_id, {s.customer_id})).get(s.customer_id)
    found, overall, n = await why.reasons(session, tenant.tenant_id, s, zone, name or "")
    return RiskReasonsOut(
        reasons=[
            RiskReasonOut(kind=r.kind, text=r.text, late_pct=r.late_pct, deliveries=r.deliveries)
            for r in found
        ],
        overall_late_pct=overall,
        deliveries=n,
    )


@shipment_router.get("/{shipment_id}/address-check", response_model=AddressCheckOut)
async def check_shipment_address(
    shipment_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """The shipment's delivery address, checked against earlier deliveries (not itself)."""
    s = await shipments.get_shipment(session, tenant.tenant_id, shipment_id)
    c = await addresses.check(
        session,
        tenant.tenant_id,
        line1=s.destination_line1 or "",
        city=s.destination_city,
        region=s.destination_region,
        postal_code=s.destination_postal_code,
        country=s.destination_country,
        exclude_shipment_id=s.id,
    )
    return _check_out(c)
