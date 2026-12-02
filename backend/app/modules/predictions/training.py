"""Training a company's delivery-time models from its own delivered shipments.

Two models, both gradient-boosted trees (scikit-learn's HistGradientBoosting):
  transit  how many hours from the start of the pickup window to delivery
  late     the chance of delivering after the delivery window ends

Honest testing: shipments are ordered by pickup date, the newest 20% are held back, the model
is fitted on the rest and scored on them, against a baseline that needs no model:
  transit  each lane's median transit time in history -> mean absolute error, hours
  late     the company's historical late rate          -> Brier score (lower is better)
A model is active only if it beats its baseline. It is then refitted on all the history.
"""

import logging
import uuid
from dataclasses import dataclass

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier, HistGradientBoostingRegressor
from sklearn.metrics import brier_score_loss, mean_absolute_error, roc_auc_score
from sklearn.preprocessing import OrdinalEncoder
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.outbox import record_event
from app.modules.predictions import features as F
from app.modules.predictions.models import MlModel, ModelKind

log = logging.getLogger(__name__)

MIN_EXAMPLES = 100  # delivered shipments needed before training at all
MIN_LATE = 10  # and late ones among them, for the late model
HOLDOUT = 0.2
KEEP = 10  # model versions kept per kind


@dataclass
class TrainResult:
    examples: int
    models: list[MlModel]
    note: str = ""


def _encoder(rows: list[dict]) -> OrdinalEncoder:
    enc = OrdinalEncoder(
        handle_unknown="use_encoded_value",
        unknown_value=-1,
        encoded_missing_value=-1,
        min_frequency=3,  # rare values share one bucket instead of being memorised
        max_categories=200,
    )
    enc.fit(np.array([[r[c] for c in F.CATEGORICAL] for r in rows], dtype=object))
    return enc


def _known(rows: list[dict]) -> dict[str, list[str]]:
    """Carriers and services seen in training: quotes for others get no prediction."""
    return {k: sorted({r[k] for r in rows if r[k]}) for k in ("carrier", "service")}


def _mask() -> list[bool]:
    return [True] * len(F.CATEGORICAL) + [False] * len(F.NUMERIC)


def _regressor() -> HistGradientBoostingRegressor:
    return HistGradientBoostingRegressor(
        loss="absolute_error",
        learning_rate=0.06,
        max_iter=300,
        max_leaf_nodes=15,
        min_samples_leaf=10,
        l2_regularization=1.0,
        categorical_features=_mask(),
        random_state=0,
    )


def _classifier() -> HistGradientBoostingClassifier:
    return HistGradientBoostingClassifier(
        learning_rate=0.06,
        max_iter=300,
        max_leaf_nodes=15,
        min_samples_leaf=10,
        l2_regularization=1.0,
        categorical_features=_mask(),
        random_state=0,
    )


async def _next_version(session: AsyncSession, t: uuid.UUID, kind: ModelKind) -> int:
    v = await session.scalar(
        select(func.max(MlModel.version)).where(MlModel.tenant_id == t, MlModel.kind == kind)
    )
    return int(v or 0) + 1


async def train(session: AsyncSession, t: uuid.UUID) -> TrainResult:
    examples = await F.history(session, t)
    n = len(examples)
    if n < MIN_EXAMPLES:
        return TrainResult(
            n, [], f"Needs {MIN_EXAMPLES} delivered shipments to learn from; there are {n}."
        )

    rows = [F.row(e.shipment) for e in examples]
    cut = int(n * (1 - HOLDOUT))
    train_rows, test_rows = rows[:cut], rows[cut:]
    test = examples[cut:]
    now = utcnow()
    made: list[MlModel] = []

    # ---- transit hours
    enc = _encoder(train_rows)
    X_tr, X_te = F.matrix(train_rows, enc), F.matrix(test_rows, enc)
    y = np.array([e.transit_hours for e in examples])
    reg = _regressor().fit(X_tr, y[:cut])
    mae = float(mean_absolute_error(y[cut:], reg.predict(X_te)))
    # Baseline: what a dispatcher would guess from history alone, the lane's median transit.
    by_lane: dict[tuple[str, str], list[float]] = {}
    for r, hrs in zip(train_rows, y[:cut], strict=True):
        by_lane.setdefault((r["origin"], r["destination"]), []).append(float(hrs))
    overall = float(np.median(y[:cut]))
    lanes = [by_lane.get((r["origin"], r["destination"]), [overall]) for r in test_rows]
    guess = np.array([float(np.median(hrs)) for hrs in lanes])
    base_mae = float(mean_absolute_error(y[cut:], guess))
    active = mae < base_mae
    if active:  # use all the history from here on
        enc_all = _encoder(rows)
        reg = _regressor().fit(F.matrix(rows, enc_all), y)
    else:
        enc_all = enc
    made.append(
        MlModel(
            tenant_id=t,
            kind=ModelKind.TRANSIT,
            version=await _next_version(session, t, ModelKind.TRANSIT),
            trained_at=now,
            samples=n,
            tested_on=len(test),
            metrics={"mae_hours": round(mae, 2)},
            baseline={"mae_hours": round(base_mae, 2), "name": "the lane's usual transit time"},
            active=active,
            note="" if active else "Not better than the lane's usual transit time yet: not used.",
            blob=F.dumps({"encoder": enc_all, "model": reg, "known": _known(rows)}),
        )
    )

    # ---- late or not
    late = np.array([e.late for e in examples], dtype=int)
    if late.sum() < MIN_LATE or late.sum() > n - MIN_LATE:
        note = (
            f"Needs at least {MIN_LATE} late and {MIN_LATE} on-time deliveries; "
            f"there are {int(late.sum())} late."
        )
        log.info("late model skipped for %s: %s", t, note)
    elif len(set(late[:cut])) < 2:
        note = "The training part of the history has only one outcome."
    else:
        note = ""
        clf = _classifier().fit(X_tr, late[:cut])
        p = clf.predict_proba(X_te)[:, 1]
        rate = float(late[:cut].mean())
        brier = float(brier_score_loss(late[cut:], p))
        base_brier = float(brier_score_loss(late[cut:], np.full(len(p), rate)))
        auc = float(roc_auc_score(late[cut:], p)) if len(set(late[cut:])) == 2 else None
        active = brier < base_brier
        if active:
            clf = _classifier().fit(F.matrix(rows, enc_all), late)
        made.append(
            MlModel(
                tenant_id=t,
                kind=ModelKind.LATE,
                version=await _next_version(session, t, ModelKind.LATE),
                trained_at=now,
                samples=n,
                tested_on=len(test),
                metrics={
                    "brier": round(brier, 4),
                    "auc": round(auc, 3) if auc is not None else None,
                    "late_rate": round(float(late.mean()), 4),
                },
                baseline={"brier": round(base_brier, 4), "name": "the historical late rate"},
                active=active,
                note=""
                if active
                else "Not better than the historical late rate yet, so it isn't used.",
                blob=F.dumps(
                    {"encoder": enc_all if active else enc, "model": clf, "known": _known(rows)}
                ),
            )
        )
    for m in made:
        session.add(m)
    await session.flush()
    for kind in {m.kind for m in made}:  # keep the newest versions only
        newest = await session.scalar(
            select(func.max(MlModel.version)).where(MlModel.tenant_id == t, MlModel.kind == kind)
        )
        old = await session.scalars(
            select(MlModel).where(
                MlModel.tenant_id == t, MlModel.kind == kind, MlModel.version <= int(newest) - KEEP
            )
        )
        for m in old:
            await session.delete(m)
    record_event(
        session,
        t,
        "predictions.trained",
        "-",
        {"examples": n, "active": [m.kind.value for m in made if m.active]},
    )
    await session.commit()
    return TrainResult(n, made, note)
