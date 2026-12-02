"""Trained models and prediction settings (company database).

Each company's models are trained only on its own history (see training.py). A model is kept
with the metrics it scored on held-back data and the baseline it had to beat; only models that
beat their baseline are active, and the newest active model of each kind is used.
"""

import uuid
from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from typing import Any

from sqlalchemy import JSON, Integer, LargeBinary, Numeric, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import TenantBase, TenantMixin, TimestampMixin, UtcDateTime


class ModelKind(StrEnum):
    TRANSIT = "transit"  # hours from the start of the pickup window to delivery
    LATE = "late"  # chance of delivering after the delivery window


class MlModel(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "ml_models"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    kind: Mapped[ModelKind] = mapped_column(String(20), index=True)
    version: Mapped[int] = mapped_column(Integer)
    trained_at: Mapped[datetime] = mapped_column(UtcDateTime())
    samples: Mapped[int] = mapped_column(Integer)  # rows trained on
    tested_on: Mapped[int] = mapped_column(Integer)  # held-back rows it was scored on
    # e.g. {"mae_hours": 2.1} / {"brier": 0.11, "auc": 0.82, "late_rate": 0.18}
    metrics: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    baseline: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    active: Mapped[bool] = mapped_column(default=False)  # beat its baseline
    note: Mapped[str] = mapped_column(String(300), default="")  # why not active, etc.
    blob: Mapped[bytes] = mapped_column(LargeBinary)  # the fitted estimator and encoders


class PredictionSettings(TenantMixin, TimestampMixin, TenantBase):
    __tablename__ = "prediction_settings"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    # What a late delivery costs the company (refunds, penalties, lost goodwill), in USD. Set,
    # it ranks quotes by price + chance of lateness x this; unset, quotes are ranked by price.
    late_cost: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
