"""Lanewise credit: balance and activity, adding credit through Stripe Checkout, and Stripe's
webhook. Owners and admins manage credit; labels draw on it automatically when bought.
"""

import json
import logging
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.db import get_control_session, open_tenant_session, utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.core.tenancy import TenantContext, get_tenant_session, require_role
from app.modules.billing import service, stripe
from app.modules.billing.models import EntryKind, WalletEntry
from app.modules.identity.models import ADMIN_ROLES, Organization, User

log = logging.getLogger("billing")
router = APIRouter(prefix="/v1/billing", tags=["billing"])
CENT = Decimal("0.01")
admins = require_role(ADMIN_ROLES)


class WalletEntryOut(BaseModel):
    id: uuid.UUID
    kind: Literal["credit", "label_fee", "label_refund", "adjustment"]
    amount: Decimal
    balance_after: Decimal
    description: str
    shipment_id: uuid.UUID | None
    receipt_url: str
    created_by_name: str
    created_at: datetime


class WalletOut(BaseModel):
    balance: Decimal
    currency: str
    label_fee: Decimal  # 0 = fees are off
    labels_left: int | None  # how many labels the balance covers; None when fees are off
    low_balance_alert: Decimal
    can_add_credit: bool  # Stripe is set up on the server
    test_mode: bool  # Stripe test keys: no real card is charged
    min_top_up: Decimal
    max_top_up: Decimal
    month_fees: Decimal  # label fees taken this month, after refunds
    month_labels: int
    month_credit: Decimal
    entries: list[WalletEntryOut]


class WalletPatch(BaseModel):
    low_balance_alert: Decimal = Field(ge=0, le=100000, decimal_places=2)


class CreditCheckoutIn(BaseModel):
    amount: Decimal = Field(decimal_places=2)


class CreditCheckoutOut(BaseModel):
    url: str


class CreditConfirmIn(BaseModel):
    session_id: str = Field(min_length=8, max_length=200, pattern=r"^cs_[A-Za-z0-9_]+$")


class CreditConfirmOut(BaseModel):
    status: Literal["added", "already_added", "pending"]
    amount: Decimal | None = None
    wallet: WalletOut


async def _wallet_out(session: AsyncSession, t: uuid.UUID) -> WalletOut:
    w = await service.wallet(session, t)
    fee = service.label_fee()
    start = utcnow().replace(day=1, hour=0, minute=0, second=0, microsecond=0)

    async def total(*kinds: EntryKind):
        return await session.scalar(
            select(func.coalesce(func.sum(WalletEntry.amount), 0)).where(
                WalletEntry.tenant_id == t,
                WalletEntry.created_at >= start,
                WalletEntry.kind.in_([str(k) for k in kinds]),
            )
        )

    fees = Decimal(await total(EntryKind.LABEL_FEE, EntryKind.LABEL_REFUND) or 0)
    labels = await session.scalar(
        select(func.count()).where(
            WalletEntry.tenant_id == t,
            WalletEntry.created_at >= start,
            WalletEntry.kind == str(EntryKind.LABEL_FEE),
        )
    )
    refunds = await session.scalar(
        select(func.count()).where(
            WalletEntry.tenant_id == t,
            WalletEntry.created_at >= start,
            WalletEntry.kind == str(EntryKind.LABEL_REFUND),
        )
    )
    balance = Decimal(w.balance)
    return WalletOut(
        balance=balance,
        currency=service.currency(),
        label_fee=fee,
        labels_left=max(0, int(balance // fee)) if fee > 0 else None,
        low_balance_alert=w.low_balance_alert,
        can_add_credit=stripe.configured(),
        test_mode=stripe.test_mode(),
        min_top_up=service.MIN_TOP_UP,
        max_top_up=service.MAX_TOP_UP,
        month_fees=(-fees).quantize(CENT),
        month_labels=(labels or 0) - (refunds or 0),
        month_credit=Decimal(await total(EntryKind.CREDIT, EntryKind.ADJUSTMENT) or 0).quantize(
            CENT
        ),
        entries=[
            WalletEntryOut.model_validate(e, from_attributes=True)
            for e in await service.entries(session, t)
        ],
    )


@router.get("/wallet", response_model=WalletOut)
async def get_wallet(
    tenant: TenantContext = Depends(admins),
    session: AsyncSession = Depends(get_tenant_session),
):
    out = await _wallet_out(session, tenant.tenant_id)
    await session.commit()  # keeps the wallet row if this was the first look
    return out


@router.patch("/wallet", response_model=WalletOut)
async def update_wallet(
    body: WalletPatch,
    tenant: TenantContext = Depends(admins),
    session: AsyncSession = Depends(get_tenant_session),
):
    w = await service.wallet(session, tenant.tenant_id, lock=True)
    w.low_balance_alert = body.low_balance_alert
    record_event(
        session,
        tenant.tenant_id,
        "billing.alert_changed",
        str(w.id),
        {"alert": str(body.low_balance_alert)},
    )
    await session.commit()
    return await _wallet_out(session, tenant.tenant_id)


@router.post("/credit/checkout", response_model=CreditCheckoutOut)
async def start_checkout(
    body: CreditCheckoutIn,
    tenant: TenantContext = Depends(admins),
    control: AsyncSession = Depends(get_control_session),
):
    """Opens Stripe's hosted payment page for `amount`. Credit is added once Stripe says the
    payment went through (webhook, or the return to Lanewise, whichever comes first)."""
    if not service.MIN_TOP_UP <= body.amount <= service.MAX_TOP_UP:
        raise DomainError(
            f"Add between ${service.MIN_TOP_UP:,.0f} and ${service.MAX_TOP_UP:,.0f} at a time"
        )
    org = await control.get(Organization, tenant.tenant_id)
    user = await control.get(User, tenant.user_id)
    base = get_settings().web_base_url.rstrip("/")
    checkout = await stripe.create_checkout(
        amount=body.amount,
        tenant_id=str(tenant.tenant_id),
        user_id=str(tenant.user_id),
        email=user.email if user else "",
        company=org.name if org else "",
        success_url=f"{base}/settings/billing?credit={{CHECKOUT_SESSION_ID}}",
        cancel_url=f"{base}/settings/billing?credit=cancelled",
    )
    return CreditCheckoutOut(url=checkout["url"])


@router.post("/credit/confirm", response_model=CreditConfirmOut)
async def confirm_checkout(
    body: CreditConfirmIn,
    tenant: TenantContext = Depends(admins),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Called when the browser comes back from Stripe: adds the credit if it's paid."""
    checkout = await stripe.get_checkout(body.session_id)
    meta = checkout.get("metadata") or {}
    if meta.get("tenant_id") != str(tenant.tenant_id):
        raise NotFound("Payment not found")
    user = await control.get(User, tenant.user_id)
    by = (user.name or user.email) if user else ""
    entry = await service.credit_from_checkout(session, tenant.tenant_id, checkout, by)
    if entry is not None:
        status, amount = "added", entry.amount
    elif checkout.get("payment_status") == "paid":
        status, amount = "already_added", None
    else:
        status, amount = "pending", None
    return CreditConfirmOut(
        status=status, amount=amount, wallet=await _wallet_out(session, tenant.tenant_id)
    )


@router.post("/stripe/webhook", include_in_schema=False)
async def stripe_webhook(request: Request, control: AsyncSession = Depends(get_control_session)):
    """Stripe tells Lanewise a Checkout payment finished. Signed with STRIPE_WEBHOOK_SECRET."""
    from app.modules.identity.provisioning import WorkspaceUnavailable, tenant_db_for

    payload = await request.body()
    stripe.verify_webhook(payload, request.headers.get("stripe-signature", ""))
    event = json.loads(payload)
    if event.get("type") not in (
        "checkout.session.completed",
        "checkout.session.async_payment_succeeded",
    ):
        return {"received": True}
    checkout = event["data"]["object"]
    meta = checkout.get("metadata") or {}
    if meta.get("purpose") != "lanewise_credit":
        return {"received": True}
    try:
        tenant_id = uuid.UUID(meta.get("tenant_id", ""))
        db_name = await tenant_db_for(control, tenant_id)
    except (ValueError, WorkspaceUnavailable):
        log.warning("stripe webhook for an unknown company")
        return {"received": True}
    if checkout.get("invoice") and not isinstance(checkout["invoice"], dict):
        try:  # the event only has the invoice id; fetch it for the receipt link
            checkout = await stripe.get_checkout(checkout["id"])
        except DomainError:
            pass
    user = None
    try:
        user = await control.get(User, uuid.UUID(meta.get("user_id", "")))
    except ValueError:
        pass
    async with open_tenant_session(db_name) as session:
        by = (user.name or user.email) if user else ""
        await service.credit_from_checkout(session, tenant_id, checkout, by)
    return {"received": True}
