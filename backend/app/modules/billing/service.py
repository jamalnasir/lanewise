"""Lanewise credit: the per-label fee, adding credit from a paid Stripe Checkout, and refunds.

Every change goes through `_post`, which locks the wallet row, writes a ledger entry and moves
the balance in the same transaction. Entries carry a unique reference, so a Checkout session is
credited once however many times Stripe or the browser reports it, and a label is charged and
refunded at most once.
"""

import logging
import uuid
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.errors import PaymentRequired
from app.core.outbox import record_event
from app.modules.billing.models import EntryKind, Wallet, WalletEntry

log = logging.getLogger("billing")

MIN_TOP_UP = Decimal("10")
MAX_TOP_UP = Decimal("5000")


def label_fee() -> Decimal:
    return max(Decimal("0"), Decimal(get_settings().label_fee)).quantize(Decimal("0.01"))


def currency() -> str:
    return get_settings().stripe_currency.upper()


def fee_for(account) -> Decimal:
    """The fee for a label bought on `account` (None = a built-in test carrier). Labels on a
    carrier's sandbox account are free: the carrier doesn't charge for them either."""
    if account is not None and str(getattr(account, "environment", "")) == "sandbox":
        return Decimal("0")
    return label_fee()


async def wallet(session: AsyncSession, tenant_id: uuid.UUID, *, lock: bool = False) -> Wallet:
    q = select(Wallet).where(Wallet.tenant_id == tenant_id)
    if lock:
        q = q.with_for_update()
    w = await session.scalar(q)
    if w is None:
        w = Wallet(
            tenant_id=tenant_id,
            balance=Decimal("0.00"),
            currency=currency(),
            low_balance_alert=Decimal("10.00"),
        )
        session.add(w)
        await session.flush()
    return w


async def _has(session: AsyncSession, reference: str) -> bool:
    return (
        await session.scalar(select(WalletEntry.id).where(WalletEntry.reference == reference))
    ) is not None


async def _post(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    kind: EntryKind,
    amount: Decimal,
    description: str,
    *,
    reference: str | None = None,
    shipment_id: uuid.UUID | None = None,
    receipt_url: str = "",
    by: str = "",
) -> tuple[Wallet, WalletEntry | None, Decimal]:
    """Adds `amount` (negative takes credit). Returns the wallet, the new entry (None when
    `reference` was already posted) and the balance before."""
    w = await wallet(session, tenant_id, lock=True)
    before = Decimal(w.balance)
    if reference and await _has(session, reference):
        return w, None, before
    w.balance = before + amount
    entry = WalletEntry(
        tenant_id=tenant_id,
        kind=str(kind),
        amount=amount,
        balance_after=w.balance,
        description=description[:300],
        reference=reference,
        shipment_id=shipment_id,
        receipt_url=receipt_url[:500],
        created_by_name=by[:120],
    )
    session.add(entry)
    await session.flush()
    return w, entry, before


async def adjust(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    amount: Decimal,
    description: str,
    *,
    reference: str,
    by: str = "Lanewise",
) -> WalletEntry | None:
    """A credit (or debit) made by Lanewise, not paid by card: corrections, goodwill, or the
    local demo's starting credit. Happens once per `reference`; None if it already did."""
    _, entry, _ = await _post(
        session, tenant_id, EntryKind.ADJUSTMENT, amount, description, reference=reference, by=by
    )
    await session.commit()
    return entry


# ---------------------------------------------------------------- labels


def _label_ref(shipment_id: uuid.UUID, tracking: str) -> str:
    return f"label:{shipment_id}:{tracking}"


async def check_label_credit(session: AsyncSession, tenant_id: uuid.UUID, account) -> None:
    """Before asking the carrier for a label: stop if the fee can't be paid."""
    fee = fee_for(account)
    if fee <= 0:
        return
    w = await wallet(session, tenant_id)
    if Decimal(w.balance) < fee:
        raise PaymentRequired(
            f"Not enough Lanewise credit for this label: it takes {_money(fee)} and "
            f"{_money(w.balance)} is left. An owner or admin can add credit in Settings › Billing."
        )


async def charge_label(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    shipment,
    account,
    by: str = "",
) -> bool:
    """Takes the fee for the label just bought (same transaction as the label). True when this
    fee took the balance below the company's low-credit alert."""
    fee = fee_for(account)
    if fee <= 0:
        return False
    w, entry, before = await _post(
        session,
        tenant_id,
        EntryKind.LABEL_FEE,
        -fee,
        f"Label {shipment.tracking_number} · {shipment.number}",
        reference=_label_ref(shipment.id, shipment.tracking_number),
        shipment_id=shipment.id,
        by=by,
    )
    if entry is None:
        return False
    alert = Decimal(w.low_balance_alert)
    if alert > 0 and before >= alert > Decimal(w.balance):
        record_event(
            session,
            tenant_id,
            "billing.low_credit",
            str(w.id),
            {"balance": str(w.balance), "alert": str(alert)},
        )
        return True
    return False


async def email_low_credit(control: AsyncSession, tenant_id: uuid.UUID, balance, alert) -> int:
    """Tells the company's owners and admins that credit is running low."""
    from app.core.email import EmailMessage, get_email_sender
    from app.modules.identity.models import ADMIN_ROLES, Membership, User

    rows = await control.execute(
        select(User.email)
        .join(Membership, Membership.user_id == User.id)
        .where(
            Membership.tenant_id == tenant_id,
            Membership.role.in_([str(r) for r in ADMIN_ROLES]),
            User.is_active.is_(True),
        )
    )
    link = f"{get_settings().web_base_url.rstrip('/')}/settings/billing"
    sent = 0
    for (email,) in rows.all():
        try:
            await get_email_sender().send(
                EmailMessage(
                    to=email,
                    subject=f"Lanewise credit is low: {_money(balance)} left",
                    text=(
                        f"Your Lanewise credit is down to {_money(balance)}, below the "
                        f"{_money(alert)} alert you set. Labels stop when the credit can't "
                        f"cover the {_money(label_fee())} fee, so add credit to keep shipping."
                    ),
                    link=link,
                    action_label="Add credit",
                )
            )
            sent += 1
        except Exception:  # the label is bought; a failed email must not undo it
            log.exception("low credit email failed")
    return sent


async def refund_label(session: AsyncSession, tenant_id: uuid.UUID, shipment, by: str = "") -> bool:
    """Gives back the fee of the label being voided, if one was taken."""
    ref = _label_ref(shipment.id, shipment.tracking_number)
    fee_entry = await session.scalar(select(WalletEntry).where(WalletEntry.reference == ref))
    if fee_entry is None:
        return False
    _, entry, _ = await _post(
        session,
        tenant_id,
        EntryKind.LABEL_REFUND,
        -Decimal(fee_entry.amount),
        f"Voided label {shipment.tracking_number} · {shipment.number}",
        reference=f"refund:{ref}",
        shipment_id=shipment.id,
        by=by,
    )
    return entry is not None


# ---------------------------------------------------------------- credit


def _money(v) -> str:
    return f"${Decimal(v):,.2f}"


async def credit_from_checkout(
    session: AsyncSession, tenant_id: uuid.UUID, checkout: dict, by: str = ""
) -> WalletEntry | None:
    """Adds a paid Checkout session's amount. Returns None if it isn't paid yet, isn't for
    this company, or was already added."""
    meta = checkout.get("metadata") or {}
    if meta.get("purpose") != "lanewise_credit" or meta.get("tenant_id") != str(tenant_id):
        return None
    if checkout.get("payment_status") != "paid":
        return None
    amount = (Decimal(checkout.get("amount_total") or 0) / 100).quantize(Decimal("0.01"))
    if amount <= 0:
        return None
    invoice = checkout.get("invoice")
    receipt = invoice.get("hosted_invoice_url", "") if isinstance(invoice, dict) else ""
    try:
        _, entry, _ = await _post(
            session,
            tenant_id,
            EntryKind.CREDIT,
            amount,
            "Credit added by card",
            reference=f"checkout:{checkout['id']}",
            receipt_url=receipt or "",
            by=by,
        )
    except IntegrityError:  # the webhook and the browser arrived together; one of them won
        await session.rollback()
        return None
    if entry is not None:
        record_event(
            session,
            tenant_id,
            "billing.credit_added",
            str(entry.id),
            {"amount": str(amount), "balance": str(entry.balance_after), "by": by},
        )
        await session.commit()
    return entry


async def entries(
    session: AsyncSession, tenant_id: uuid.UUID, limit: int = 100
) -> list[WalletEntry]:
    rows = await session.scalars(
        select(WalletEntry)
        .where(WalletEntry.tenant_id == tenant_id)
        .order_by(WalletEntry.created_at.desc())
        .limit(limit)
    )
    return list(rows)
