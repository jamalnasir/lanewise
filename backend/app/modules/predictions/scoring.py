"""Using a company's active models: predicted delivery and chance of lateness for shipments
still on their way, and the on-time chance of each carrier rate quote."""

import uuid
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal
from typing import Any

import numpy as np
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.modules.predictions import features as F
from app.modules.predictions.models import MlModel, ModelKind, PredictionSettings
from app.modules.shipments.models import RiskLevel, Shipment, ShipmentStatus

ACTIVE = [
    ShipmentStatus.DRAFT,
    ShipmentStatus.BOOKED,
    ShipmentStatus.ASSIGNED,
    ShipmentStatus.PICKED_UP,
    ShipmentStatus.IN_TRANSIT,
    ShipmentStatus.OUT_FOR_DELIVERY,
]
# Chance of lateness -> risk level, where the late model is active.
HIGH_AT = Decimal("0.6")
MEDIUM_AT = Decimal("0.3")

_cache: dict[uuid.UUID, Any] = {}  # model id -> its loaded estimator (ids never change)


@dataclass
class Loaded:
    record: MlModel
    obj: dict[str, Any]  # {"encoder", "model", "known"}


async def active_models(session: AsyncSession, t: uuid.UUID) -> dict[ModelKind, Loaded]:
    out: dict[ModelKind, Loaded] = {}
    for kind in (ModelKind.TRANSIT, ModelKind.LATE):
        m = await session.scalar(
            select(MlModel)
            .where(MlModel.tenant_id == t, MlModel.kind == kind, MlModel.active.is_(True))
            .order_by(MlModel.version.desc())
            .limit(1)
        )
        if m is not None:
            if m.id not in _cache:
                _cache[m.id] = F.loads(m.blob)
            out[kind] = Loaded(m, _cache[m.id])
    return out


def risk_for(p: Decimal) -> RiskLevel:
    return RiskLevel.HIGH if p >= HIGH_AT else RiskLevel.MEDIUM if p >= MEDIUM_AT else RiskLevel.LOW


def _predict(loaded: Loaded, rows: list[dict], proba: bool) -> np.ndarray:
    X = F.matrix(rows, loaded.obj["encoder"])
    return loaded.obj["model"].predict_proba(X)[:, 1] if proba else loaded.obj["model"].predict(X)


async def score_shipments(
    session: AsyncSession, t: uuid.UUID, shipments: list[Shipment] | None = None
) -> int:
    """Updates predictions on shipments still on their way (all of them, or the given ones)."""
    models = await active_models(session, t)
    if not models:
        return 0
    if shipments is None:
        shipments = list(
            await session.scalars(
                select(Shipment).where(Shipment.tenant_id == t, Shipment.status.in_(ACTIVE))
            )
        )
    shipments = [s for s in shipments if s.status in ACTIVE]
    if not shipments:
        return 0
    rows = [F.row(s) for s in shipments]
    now = utcnow()
    hours = (
        _predict(models[ModelKind.TRANSIT], rows, False) if ModelKind.TRANSIT in models else None
    )
    late = _predict(models[ModelKind.LATE], rows, True) if ModelKind.LATE in models else None
    for i, s in enumerate(shipments):
        if hours is not None:
            s.predicted_delivery_at = s.pickup_window_start + timedelta(
                hours=max(0.0, float(hours[i]))
            )
        if late is not None:
            p = Decimal(str(round(float(late[i]), 4)))
            s.late_probability = p
            if s.risk_source not in ("exception", "sensor"):  # a reported problem or a
                # sensor reading out of range keeps its high risk
                s.risk_level = risk_for(p)
                s.risk_source = "model"
        s.predicted_at = now
    await session.commit()
    return len(shipments)


@dataclass
class QuoteScore:
    on_time_probability: float | None  # None: no history for this carrier/service
    expected_cost: Decimal | None  # price + chance of lateness x the company's late cost


async def late_cost(session: AsyncSession, t: uuid.UUID) -> Decimal | None:
    row = await session.scalar(select(PredictionSettings).where(PredictionSettings.tenant_id == t))
    if row is None or row.late_cost is None:
        return None
    return Decimal(row.late_cost).quantize(Decimal("0.01"))


async def score_quotes(
    session: AsyncSession, t: uuid.UUID, shipment: Shipment, quotes: list[tuple[str, str, Decimal]]
) -> list[QuoteScore]:
    """quotes: (carrier, service, price). Carriers or services the late model never saw get no
    prediction rather than a guess."""
    models = await active_models(session, t)
    loaded = models.get(ModelKind.LATE)
    cost = await late_cost(session, t)
    if loaded is None or not quotes:
        return [QuoteScore(None, None) for _ in quotes]
    known = loaded.obj.get("known", {})
    rows, idx = [], []
    for i, (carrier, service, _) in enumerate(quotes):
        if carrier.lower() in known.get("carrier", []) and service.lower() in known.get(
            "service", []
        ):
            rows.append(F.row(shipment, carrier=carrier, service=service))
            idx.append(i)
    p = _predict(loaded, rows, True) if rows else np.array([])
    out = [QuoteScore(None, None) for _ in quotes]
    for j, i in enumerate(idx):
        on_time = round(1 - float(p[j]), 4)
        price = quotes[i][2]
        out[i] = QuoteScore(
            on_time,
            (price + cost * Decimal(str(1 - on_time))).quantize(Decimal("0.01"))
            if cost is not None
            else None,
        )
    return out
