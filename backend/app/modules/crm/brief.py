"""The account brief on a customer's page: what is true about the account right now, written by
rules from its shipments, exceptions and the Customer agent's open drafts. Nothing is invented:
a figure without enough history (volume change on a new account) is left out."""

import uuid
from collections import Counter
from datetime import timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.db import utcnow
from app.core.errors import NotFound
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session
from app.modules.crm.models import Customer
from app.modules.shipments.models import Shipment, ShipmentStatus
from app.modules.shipments.state import ACTIVE_STATUSES

router = APIRouter(prefix="/v1/customers", tags=["crm"])
MIN_PRIOR_LOADS = 5  # below this, a period-over-period change says nothing


class BriefAction(BaseModel):
    suggestion_id: uuid.UUID
    title: str
    kind: str


class AccountBrief(BaseModel):
    headline: str
    active_shipments: int
    arriving_today: int
    on_time_30d: float | None
    open_exceptions: int
    delivered_30d: int
    volume_change: float | None  # vs the 30 days before; None without enough history
    revenue_30d: Decimal
    revenue_prev_30d: Decimal
    revenue_change: float | None
    avg_charge_30d: Decimal | None  # per delivered load
    top_lane: str
    top_lane_loads: int
    actions: list[BriefAction]  # the Customer agent's open drafts for this account


@router.get("/{customer_id}/brief", response_model=AccountBrief)
async def account_brief(
    customer_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    from app.modules.ai.models import AgentSuggestion, SuggestionStatus
    from app.modules.insights.api import collect_exceptions

    t = tenant.tenant_id
    c = await session.scalar(
        select(Customer)
        .where(Customer.tenant_id == t, Customer.id == customer_id)
        .options(selectinload(Customer.contacts))
    )
    if c is None:
        raise NotFound("Customer not found")
    now = utcnow()
    month, before = now - timedelta(days=30), now - timedelta(days=60)
    rows = list(
        await session.scalars(
            select(Shipment).where(Shipment.tenant_id == t, Shipment.customer_id == c.id)
        )
    )
    active = [s for s in rows if s.status in ACTIVE_STATUSES]
    today = now.date()
    arriving = sum(1 for s in active if (s.eta or s.delivery_window_end).date() == today)
    delivered = [s for s in rows if s.status == ShipmentStatus.DELIVERED]
    recent = [s for s in delivered if s.delivery_window_start >= month]
    prior = [s for s in delivered if before <= s.delivery_window_start < month]
    on_time = round(sum(s.delay_minutes == 0 for s in recent) / len(recent), 3) if recent else None
    revenue = sum((s.rate_amount or Decimal(0) for s in recent), Decimal(0))
    revenue_prev = sum((s.rate_amount or Decimal(0) for s in prior), Decimal(0))

    def change(cur: float, prev: float, enough: bool) -> float | None:
        return round((cur - prev) / prev, 3) if enough and prev else None

    enough = len(prior) >= MIN_PRIOR_LOADS
    lanes = Counter(
        f"{s.origin_city} → {s.destination_city}" for s in rows if s.created_at >= month
    )
    lane, lane_n = lanes.most_common(1)[0] if lanes else ("", 0)
    numbers = {s.number for s in rows}
    exceptions = sum(1 for e in (await collect_exceptions(session, t)).items if e.ref in numbers)
    drafts = list(
        await session.scalars(
            select(AgentSuggestion)
            .where(
                AgentSuggestion.tenant_id == t,
                AgentSuggestion.agent == "customer",
                AgentSuggestion.status == SuggestionStatus.OPEN,
                AgentSuggestion.ref.in_(numbers) if numbers else AgentSuggestion.ref == "",
            )
            .order_by(AgentSuggestion.created_at.desc())
            .limit(3)
        )
    )

    contact = next((x for x in c.contacts if x.is_primary), None) or (
        c.contacts[0] if c.contacts else None
    )
    parts = [
        f"{c.name} has {len(active)} active shipment{'s' if len(active) != 1 else ''}",
    ]
    if on_time is not None:
        parts.append(f"on-time is {on_time:.1%} over 30 days")
    if exceptions:
        verb = "s need" if exceptions != 1 else " needs"
        parts.append(f"{exceptions} open exception{verb} attention")
    headline = ", ".join(parts[:-1]) + (" and " if len(parts) > 1 else "") + parts[-1] + "."
    if contact and c.contact_preference:
        headline += f" {contact.name.split()[0]} prefers {c.contact_preference.lower()}."

    return AccountBrief(
        headline=headline,
        active_shipments=len(active),
        arriving_today=arriving,
        on_time_30d=on_time,
        open_exceptions=exceptions,
        delivered_30d=len(recent),
        volume_change=change(len(recent), len(prior), enough),
        revenue_30d=revenue,
        revenue_prev_30d=revenue_prev,
        revenue_change=change(float(revenue), float(revenue_prev), enough),
        avg_charge_30d=round(revenue / len(recent), 2) if recent else None,
        top_lane=lane,
        top_lane_loads=lane_n,
        actions=[BriefAction(suggestion_id=d.id, title=d.title, kind=d.kind) for d in drafts],
    )
