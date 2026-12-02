"""Delivery feedback: customers rate a delivered load on its public tracking page (1-5 stars,
optionally how likely they are to recommend the sender, 0-10, and a comment). The app reads it
back as NPS per customer and for the workspace, and as an average rating per driver.

NPS = % promoters (9-10) − % detractors (0-6) of the answers that include the 0-10 question.
"""

import uuid
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_control_session, open_tenant_session, utcnow
from app.core.errors import DomainError, NotFound
from app.core.ratelimit import RateLimiter, client_ip
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session
from app.modules.crm.queries import customer_names
from app.modules.feedback.models import DeliveryFeedback
from app.modules.identity.provisioning import WorkspaceUnavailable, tenant_db_for
from app.modules.shipments.models import Shipment, ShipmentStatus
from app.modules.tracking.share import read_share_token

router = APIRouter(prefix="/v1/feedback", tags=["feedback"])
public_router = APIRouter(prefix="/v1/public/track", tags=["tracking (public)"])

ANSWER_DAYS = 30  # a delivery can be rated for this long after it's delivered
feedback_limiter = RateLimiter("feedback-ip", limit=30, window_seconds=60 * 60)
NOT_FOUND = "This tracking link isn't valid"


class FeedbackIn(BaseModel):
    rating: int = Field(ge=1, le=5, description="The delivery, 1 to 5 stars")
    nps: int | None = Field(default=None, ge=0, le=10, description="How likely to recommend")
    comment: str = Field(default="", max_length=1000)


class FeedbackOut(BaseModel):
    rating: int
    nps: int | None
    comment: str
    created_at: datetime


class Score(BaseModel):
    responses: int = 0  # answers in the period
    nps: int | None = None  # −100..100, from answers with the 0-10 question
    nps_responses: int = 0
    avg_rating: float | None = None  # 1..5


class FeedbackItem(BaseModel):
    shipment_id: uuid.UUID
    shipment_number: str
    customer_id: uuid.UUID
    customer_name: str
    driver_id: uuid.UUID | None
    rating: int
    nps: int | None
    comment: str
    created_at: datetime


class FeedbackSummary(BaseModel):
    days: int
    overall: Score
    previous: Score  # the period before, for the change
    recent: list[FeedbackItem]


def score(rows: list[DeliveryFeedback]) -> Score:
    if not rows:
        return Score()
    with_nps = [r.nps for r in rows if r.nps is not None]
    nps = None
    if with_nps:
        promoters = sum(n >= 9 for n in with_nps)
        detractors = sum(n <= 6 for n in with_nps)
        nps = round((promoters - detractors) * 100 / len(with_nps))
    return Score(
        responses=len(rows),
        nps=nps,
        nps_responses=len(with_nps),
        avg_rating=round(sum(r.rating for r in rows) / len(rows), 2),
    )


async def _rows(
    session: AsyncSession, t: uuid.UUID, since: datetime, until: datetime | None = None
):
    stmt = select(DeliveryFeedback).where(
        DeliveryFeedback.tenant_id == t, DeliveryFeedback.created_at >= since
    )
    if until is not None:
        stmt = stmt.where(DeliveryFeedback.created_at < until)
    return list(await session.scalars(stmt))


async def scores_by(
    session: AsyncSession, t: uuid.UUID, field: str, ids: list[uuid.UUID], days: int = 90
) -> dict[uuid.UUID, Score]:
    """Per customer (field="customer_id") or per driver (field="driver_id")."""
    if not ids:
        return {}
    col = getattr(DeliveryFeedback, field)
    rows = list(
        await session.scalars(
            select(DeliveryFeedback).where(
                DeliveryFeedback.tenant_id == t,
                col.in_(ids),
                DeliveryFeedback.created_at >= utcnow() - timedelta(days=days),
            )
        )
    )
    grouped: dict[uuid.UUID, list[DeliveryFeedback]] = {}
    for r in rows:
        grouped.setdefault(getattr(r, field), []).append(r)
    return {k: score(v) for k, v in grouped.items()}


@router.get("/summary", response_model=FeedbackSummary)
async def summary(
    days: int = Query(default=90, ge=7, le=365),
    customer_id: uuid.UUID | None = None,
    driver_id: uuid.UUID | None = None,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    t = tenant.tenant_id
    now = utcnow()
    cur = await _rows(session, t, now - timedelta(days=days))
    prev = await _rows(session, t, now - timedelta(days=days * 2), now - timedelta(days=days))

    def keep(r: DeliveryFeedback) -> bool:
        return (customer_id is None or r.customer_id == customer_id) and (
            driver_id is None or r.driver_id == driver_id
        )

    cur, prev = [r for r in cur if keep(r)], [r for r in prev if keep(r)]
    latest = sorted(cur, key=lambda r: r.created_at, reverse=True)[:8]
    ships = (
        {
            s.id: s.number
            for s in await session.scalars(
                select(Shipment).where(Shipment.id.in_([r.shipment_id for r in latest]))
            )
        }
        if latest
        else {}
    )
    names = await customer_names(session, t, {r.customer_id for r in latest})
    return FeedbackSummary(
        days=days,
        overall=score(cur),
        previous=score(prev),
        recent=[
            FeedbackItem(
                shipment_id=r.shipment_id,
                shipment_number=ships.get(r.shipment_id, ""),
                customer_id=r.customer_id,
                customer_name=names.get(r.customer_id, ""),
                driver_id=r.driver_id,
                rating=r.rating,
                nps=r.nps,
                comment=r.comment,
                created_at=r.created_at,
            )
            for r in latest
        ],
    )


# ---------------------------------------------------------------- public (no sign-in)


async def feedback_state(session: AsyncSession, s: Shipment) -> tuple[bool, FeedbackOut | None]:
    """(can it be rated now, the answer so far) for the public tracking page."""
    row = await session.scalar(select(DeliveryFeedback).where(DeliveryFeedback.shipment_id == s.id))
    delivered_at = s.eta or s.delivery_window_end
    can = s.status == ShipmentStatus.DELIVERED and utcnow() - delivered_at <= timedelta(
        days=ANSWER_DAYS
    )
    out = (
        FeedbackOut(rating=row.rating, nps=row.nps, comment=row.comment, created_at=row.created_at)
        if row
        else None
    )
    return can, out


@public_router.post("/{token}/feedback", response_model=FeedbackOut)
async def give_feedback(
    token: str,
    body: FeedbackIn,
    request: Request,
    control: AsyncSession = Depends(get_control_session),
):
    """No sign-in: whoever holds the delivery's tracking link can rate it (once; again replaces)."""
    await feedback_limiter.hit(client_ip(request))
    ids = read_share_token(token)
    if ids is None:
        raise NotFound(NOT_FOUND)
    tenant_id, shipment_id = ids
    try:
        db_name = await tenant_db_for(control, tenant_id)
    except WorkspaceUnavailable as exc:
        raise NotFound(NOT_FOUND) from exc
    async with open_tenant_session(db_name) as session:
        s = await session.scalar(
            select(Shipment).where(Shipment.tenant_id == tenant_id, Shipment.id == shipment_id)
        )
        if s is None:
            raise NotFound(NOT_FOUND)
        can, _ = await feedback_state(session, s)
        if not can:
            raise DomainError("Feedback opens once the delivery is made, for 30 days")
        row = await session.scalar(
            select(DeliveryFeedback).where(DeliveryFeedback.shipment_id == s.id)
        )
        if row is None:
            row = DeliveryFeedback(tenant_id=tenant_id, shipment_id=s.id, customer_id=s.customer_id)
            session.add(row)
        row.driver_id = s.driver_id
        row.rating, row.nps, row.comment = body.rating, body.nps, body.comment.strip()
        await session.commit()
        return FeedbackOut(
            rating=row.rating, nps=row.nps, comment=row.comment, created_at=row.created_at
        )
