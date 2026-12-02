"""Rates, labels and carrier tracking for a shipment."""

import asyncio
import hashlib
import logging
import uuid
from datetime import timedelta

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.db import utcnow
from app.core.errors import Conflict, DomainError
from app.core.outbox import record_event
from app.core.storage import get_storage
from app.modules.billing import service as billing
from app.modules.carrier_gateway.base import (
    Address,
    CarrierError,
    Customs,
    Parcel,
    RateQuote,
    RateRequest,
    TrackingEvent,
)
from app.modules.carriers import service as carriers
from app.modules.customs import service as customs_service
from app.modules.shipments.models import Shipment, ShipmentEvent, ShipmentStatus
from app.modules.shipments.schemas import (
    AppliedRuleOut,
    BuyLabelIn,
    LabelCreditOut,
    RatesOut,
    ShipmentQuoteFailureOut,
    ShipmentQuoteOut,
)
from app.modules.shipments.state import can_transition
from app.modules.tracking.normalize import TrackingStatus, normalize_status

log = logging.getLogger("labels")

S = ShipmentStatus
LABEL_ALLOWED = {S.DRAFT, S.BOOKED, S.ASSIGNED}
FORWARD = [S.BOOKED, S.ASSIGNED, S.PICKED_UP, S.IN_TRANSIT, S.OUT_FOR_DELIVERY, S.DELIVERED]
TO_SHIPMENT_STATUS = {
    TrackingStatus.PICKED_UP: S.PICKED_UP,
    TrackingStatus.IN_TRANSIT: S.IN_TRANSIT,
    TrackingStatus.OUT_FOR_DELIVERY: S.OUT_FOR_DELIVERY,
    TrackingStatus.DELIVERED: S.DELIVERED,
    TrackingStatus.EXCEPTION: S.FAILED,
}


class CarrierFailed(DomainError):
    status_code = 502
    code = "carrier_error"


# ---------------------------------------------------------------- request building


def rate_request_for(s: Shipment, customs: Customs | None = None) -> RateRequest:
    missing = [
        label
        for label, value in [
            ("pickup street address", s.origin_line1),
            ("pickup postal code", s.origin_postal_code),
            ("delivery street address", s.destination_line1),
            ("delivery postal code", s.destination_postal_code),
        ]
        if not value
    ]
    if missing:
        raise DomainError(f"Add the {', '.join(missing)} to get carrier rates")
    return RateRequest(
        origin=Address(
            name=s.origin_name,
            line1=s.origin_line1,
            city=s.origin_city,
            region=s.origin_region,
            postal_code=s.origin_postal_code,
            country=s.origin_country,
            phone=s.origin_phone,
        ),
        destination=Address(
            name=s.destination_contact or s.destination_name,
            company=s.destination_name if s.destination_contact else "",
            line1=s.destination_line1,
            city=s.destination_city,
            region=s.destination_region,
            postal_code=s.destination_postal_code,
            country=s.destination_country,
            phone=s.destination_phone,
        ),
        parcels=(
            Parcel(
                weight_lb=float(s.weight_lb),
                length_in=float(s.length_in or 0),
                width_in=float(s.width_in or 0),
                height_in=float(s.height_in or 0),
                pallets=s.pallets,
            ),
        ),
        reference=s.number,
        customs=customs,
    )


# ---------------------------------------------------------------- rates


class TestModeOnly(DomainError):
    status_code = 403
    code = "test_mode"


def is_sandbox(option: carriers.CarrierOption) -> bool:
    """A built-in test carrier, or a carrier account connected to the carrier's sandbox."""
    return option.account is None or str(option.account.environment) == "sandbox"


async def get_rates(
    session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment, *, test_mode: bool = False
) -> RatesOut:
    """`test_mode` (a test API key): only sandbox accounts and test carriers are asked."""
    customs = await customs_service.customs_for(session, tenant_id, shipment)
    request = rate_request_for(shipment, customs)
    options = await carriers.carrier_options(session, tenant_id)
    if test_mode:
        options = [o for o in options if is_sandbox(o)]
    timeout = get_settings().carrier_timeout_seconds

    async def one(option: carriers.CarrierOption) -> list[RateQuote] | str:
        try:
            return await asyncio.wait_for(option.adapter.rate(request), timeout=timeout)
        except TimeoutError:
            return f"No answer within {timeout:g}s"
        except CarrierError as exc:
            return exc.message

    results = await asyncio.gather(*(one(o) for o in options))
    quotes: list[ShipmentQuoteOut] = []
    failures: list[ShipmentQuoteFailureOut] = []
    for option, result in zip(options, results, strict=True):
        name = option.account.name if option.account else option.adapter.name
        if isinstance(result, str):
            failures.append(
                ShipmentQuoteFailureOut(
                    carrier=option.adapter.code, carrier_name=name, reason=result
                )
            )
            continue
        quotes += [
            ShipmentQuoteOut(
                carrier_account_id=option.account_id,
                carrier=q.carrier,
                carrier_name=name,
                service=q.service,
                service_code=q.service_code,
                amount=q.amount,
                currency=q.currency,
                transit_days=q.transit_days,
                test_carrier=option.account is None,
            )
            for q in result
        ]
    quotes.sort(key=lambda q: (q.test_carrier, q.amount))  # real carriers first, cheapest first
    await _predict_quotes(session, tenant_id, shipment, quotes)
    credit = None
    fee = billing.label_fee()
    if fee > 0 and not test_mode:
        balance = (await billing.wallet(session, tenant_id)).balance
        credit = LabelCreditOut(
            fee=fee, balance=balance, currency=billing.currency(), enough=balance >= fee
        )
    return RatesOut(
        quotes=quotes,
        failures=failures,
        rule=await _apply_rule(session, tenant_id, shipment, quotes),
        credit=credit,
    )


async def _predict_quotes(
    session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment, quotes: list[ShipmentQuoteOut]
) -> None:
    """On-time chance per quote from the company's late model (carriers it has history for),
    and with a late-delivery cost set, the quote with the lowest expected cost."""
    from app.modules.predictions.scoring import score_quotes

    scores = await score_quotes(
        session, tenant_id, shipment, [(q.carrier, q.service, q.amount) for q in quotes]
    )
    for q, sc in zip(quotes, scores, strict=True):
        q.on_time_probability, q.expected_cost = sc.on_time_probability, sc.expected_cost
    costed = [q for q in quotes if q.expected_cost is not None]
    if len(costed) > 1:
        min(costed, key=lambda q: q.expected_cost).best_value = True


async def _apply_rule(
    session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment, quotes: list[ShipmentQuoteOut]
) -> AppliedRuleOut | None:
    """Marks the quote the first matching shipping rule recommends, and those it sets aside."""
    from app.modules.shipping_rules import engine
    from app.modules.shipping_rules import service as rules_service

    rules = await rules_service.list_rules(session, tenant_id)
    rule = engine.first_match(rules, shipment)
    if rule is None:
        return None
    choice = engine.choose(rule.action or {}, quotes)
    for i, reason in choice.excluded.items():
        quotes[i].excluded_reason = reason
    if choice.recommended is not None:
        quotes[choice.recommended].recommended = True
    names = await rules_service.customer_names(session, tenant_id, [rule])
    return AppliedRuleOut(
        id=rule.id, name=rule.name, summary=rules_service.summary(rule, names), note=choice.note
    )


# ---------------------------------------------------------------- buy / download / void


def _label_key(tenant_id: uuid.UUID, shipment: Shipment, tracking: str, fmt: str) -> str:
    return f"{tenant_id}/labels/{shipment.id}/{tracking}.{fmt.lower()}"


async def buy_label(
    session: AsyncSession,
    control: AsyncSession,
    tenant_id: uuid.UUID,
    shipment: Shipment,
    body: BuyLabelIn,
    *,
    test_mode: bool = False,
) -> Shipment:
    """`test_mode` (a test API key): sandbox accounts and test carriers only, no Lanewise fee."""
    if shipment.label_created_at and not shipment.label_voided_at:
        raise Conflict("This shipment already has a label. Void it to buy a new one.")
    if shipment.status not in LABEL_ALLOWED:
        raise DomainError(f"Labels can't be bought for a shipment that is {shipment.status}")
    customs = await customs_service.customs_for(session, tenant_id, shipment)
    if customs is None and customs_service.required_for(shipment):
        raise DomainError(
            "This shipment crosses a border: add the customs declaration before buying a label"
        )
    request = rate_request_for(shipment, customs)
    option = await carriers.option_for(session, tenant_id, body.carrier_account_id, body.carrier)
    if test_mode and not is_sandbox(option):
        raise TestModeOnly(
            "Test API keys can only buy labels on carrier sandbox accounts or the test carriers. "
            "Use a live key to buy a real label."
        )
    # Check the Lanewise fee can be paid before the carrier charges for a label.
    if not test_mode:
        await billing.check_label_credit(session, tenant_id, option.account)

    try:
        result = await option.adapter.purchase_label(
            body.service_code, request, option.label_format
        )
    except CarrierError as exc:
        raise CarrierFailed(f"{option.adapter.name}: {exc.message}") from exc

    key = _label_key(tenant_id, shipment, result.tracking_number, result.label_format)
    content_type = "application/pdf" if result.label_format == "PDF" else "text/plain"
    try:
        await get_storage().put(key, result.label_bytes, content_type)
    except Exception as exc:
        # The carrier has charged for a label we couldn't keep: void it right away.
        log.exception("label storage failed for %s; voiding", shipment.number)
        try:
            await option.adapter.void_label(result.carrier_shipment_id)
        except CarrierError:
            log.exception("void after storage failure also failed for %s", shipment.number)
        raise DomainError("The label couldn't be saved, so it was cancelled. Try again.") from exc

    invoice_key = ""
    if customs is not None:
        # Keep the carrier's own commercial invoice when it made one, else print ours.
        invoice = result.invoice_pdf or customs_service.invoice_pdf(
            customs,
            shipment,
            request.origin,
            request.destination,
            carrier=result.carrier,
            tracking_number=result.tracking_number,
        )
        invoice_key = _label_key(tenant_id, shipment, f"invoice-{result.tracking_number}", "PDF")
        try:
            await get_storage().put(invoice_key, invoice, "application/pdf")
        except Exception:  # the label is fine; the invoice can be printed from the declaration
            log.exception("invoice storage failed for %s", shipment.number)
            invoice_key = ""

    shipment.carrier = result.carrier
    shipment.carrier_account_id = option.account_id
    shipment.service = _service_name(result.carrier, body.service_code)
    shipment.service_code = body.service_code
    shipment.tracking_number = result.tracking_number
    shipment.carrier_shipment_id = result.carrier_shipment_id
    shipment.rate_amount = result.amount
    shipment.rate_currency = result.currency
    shipment.label_format = result.label_format
    shipment.label_key = key
    shipment.customs_invoice_key = invoice_key
    shipment.label_created_at = utcnow()
    shipment.label_voided_at = None
    if shipment.status == S.DRAFT:
        shipment.status = S.BOOKED
    session.add(
        ShipmentEvent(
            tenant_id=tenant_id,
            shipment_id=shipment.id,
            status=shipment.status,
            description=f"Label created · {shipment.service} · {result.tracking_number}",
        )
    )
    record_event(
        session,
        tenant_id,
        "label.purchased",
        str(shipment.id),
        {
            "number": shipment.number,
            "carrier": result.carrier,
            "tracking_number": result.tracking_number,
            "amount": str(result.amount) if result.amount is not None else None,
        },
    )
    low_credit = (
        False
        if test_mode
        else await billing.charge_label(session, tenant_id, shipment, option.account)
    )
    await session.commit()
    if low_credit:
        w = await billing.wallet(session, tenant_id)
        await billing.email_low_credit(control, tenant_id, w.balance, w.low_balance_alert)

    # Carrier webhooks only know the tracking number: index it so they reach this company.
    from app.modules.tracking.api import register_tracking_number

    await register_tracking_number(control, tenant_id, result.tracking_number, result.carrier)
    await control.commit()
    await session.refresh(shipment, ["events"])
    return shipment


def _service_name(carrier: str, code: str) -> str:
    from app.modules.carrier_gateway.adapters import dhl, fedex, ups, usps

    namers = {
        "ups": lambda c: ups.SERVICES.get(c, f"UPS service {c}"),
        "fedex": fedex.service_name,
        "usps": usps.service_name,
        "dhl": dhl.service_name,
    }
    namer = namers.get(carrier)
    return namer(code) if namer else code  # built-in test carriers use the name as the code


async def label_file(shipment: Shipment) -> tuple[bytes, str, str]:
    if not shipment.label_key or shipment.label_voided_at:
        raise DomainError("This shipment has no active label")
    data = await get_storage().get(shipment.label_key)
    ext = shipment.label_format.lower()
    content_type = "application/pdf" if ext == "pdf" else "text/plain; charset=utf-8"
    return data, content_type, f"{shipment.number}-{shipment.tracking_number}.{ext}"


async def invoice_file(
    session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment
) -> tuple[bytes, str]:
    """The commercial invoice: the copy filed with the active label, or a fresh one from the
    current declaration (for printing before a label is bought)."""
    if customs_service.has_active_label(shipment) and shipment.customs_invoice_key:
        data = await get_storage().get(shipment.customs_invoice_key)
    else:
        customs = await customs_service.customs_for(session, tenant_id, shipment)
        if customs is None:
            raise DomainError("This shipment has no customs declaration")
        request = rate_request_for(shipment, customs)
        data = customs_service.invoice_pdf(customs, shipment, request.origin, request.destination)
    return data, f"{shipment.number}-commercial-invoice.pdf"


async def void_label(session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment) -> Shipment:
    if not shipment.label_created_at or shipment.label_voided_at:
        raise DomainError("This shipment has no active label")
    if shipment.status not in LABEL_ALLOWED:
        raise DomainError("The parcel is already moving; labels can only be voided before pickup")
    option = await carriers.option_for(
        session, tenant_id, shipment.carrier_account_id, shipment.carrier
    )
    try:
        await option.adapter.void_label(shipment.carrier_shipment_id)
    except CarrierError as exc:
        raise CarrierFailed(f"{option.adapter.name}: {exc.message}") from exc
    shipment.label_voided_at = utcnow()
    await billing.refund_label(session, tenant_id, shipment)
    session.add(
        ShipmentEvent(
            tenant_id=tenant_id,
            shipment_id=shipment.id,
            status=shipment.status,
            description=f"Label voided · {shipment.tracking_number}",
        )
    )
    record_event(
        session,
        tenant_id,
        "label.voided",
        str(shipment.id),
        {"number": shipment.number, "tracking_number": shipment.tracking_number},
    )
    await session.commit()
    await session.refresh(shipment, ["events"])
    return shipment


# ---------------------------------------------------------------- tracking


def _event_key(carrier: str, e: TrackingEvent) -> str:
    parts = [carrier, e.tracking_number, e.occurred_at.isoformat(), e.carrier_code, e.description]
    raw = "|".join(parts)
    return "c:" + hashlib.sha256(raw.encode()).hexdigest()[:40]


def _advance(shipment: Shipment, target: ShipmentStatus) -> bool:
    """Move forward to `target`, stepping through intermediate statuses a carrier may skip
    (e.g. booked -> delivered). Never moves backwards. Returns True if the status changed."""
    current = shipment.status
    if target == current:
        return False
    if target == S.FAILED:
        if can_transition(current, S.FAILED):
            shipment.status = S.FAILED
            return True
        return False
    if current not in FORWARD or target not in FORWARD:
        return False
    if FORWARD.index(target) <= FORWARD.index(current):
        return False
    status = current
    for nxt in FORWARD[FORWARD.index(current) + 1 : FORWARD.index(target) + 1]:
        if can_transition(status, target):
            status = target
            break
        if can_transition(status, nxt):
            status = nxt
    if status == current:
        return False
    shipment.status = status
    return True


async def apply_tracking(
    session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment, events: list[TrackingEvent]
) -> int:
    """Store new carrier scans on the shipment and move its status forward. Returns the
    number of new scans. Duplicate scans (fetched again) are ignored."""
    carrier = shipment.carrier
    keys = {_event_key(carrier, e): e for e in events}
    existing = set(
        await session.scalars(
            select(ShipmentEvent.external_key).where(
                ShipmentEvent.shipment_id == shipment.id,
                ShipmentEvent.external_key.in_(list(keys)),
            )
        )
    )
    new = [(k, e) for k, e in keys.items() if k not in existing]
    previous = shipment.status
    for key, e in sorted(new, key=lambda kv: kv[1].occurred_at):
        target = TO_SHIPMENT_STATUS.get(normalize_status(carrier, e.carrier_code))
        if target:
            _advance(shipment, target)
        if shipment.status == S.DELIVERED:
            shipment.eta = e.occurred_at
            shipment.delay_minutes = 0
        session.add(
            ShipmentEvent(
                tenant_id=tenant_id,
                shipment_id=shipment.id,
                status=shipment.status,
                description=e.description or e.carrier_code,
                location=", ".join(x for x in [e.city, e.region] if x),
                occurred_at=e.occurred_at,
                external_key=key,
            )
        )
    shipment.tracking_checked_at = utcnow()
    if shipment.status != previous:
        record_event(
            session,
            tenant_id,
            "shipment.status_changed",
            str(shipment.id),
            {
                "number": shipment.number,
                "from": previous,
                "to": shipment.status,
                "source": "carrier",
            },
        )
    await session.commit()
    return len(new)


async def refresh_tracking(
    session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment
) -> Shipment:
    if not shipment.tracking_number or not shipment.label_created_at or shipment.label_voided_at:
        raise DomainError("This shipment has no carrier label to track")
    option = await carriers.option_for(
        session, tenant_id, shipment.carrier_account_id, shipment.carrier
    )
    try:
        events = await option.adapter.track(shipment.tracking_number)
    except CarrierError as exc:
        raise CarrierFailed(f"{option.adapter.name}: {exc.message}") from exc
    await apply_tracking(session, tenant_id, shipment, events)
    await session.refresh(shipment, ["events"])
    return shipment


async def refresh_due_tracking(session: AsyncSession, limit: int = 100) -> int:
    """Background poll for one company database: shipments with a live label that haven't
    been checked recently. Returns how many shipments were refreshed."""
    cutoff = utcnow() - timedelta(minutes=get_settings().tracking_poll_minutes)
    due = list(
        await session.scalars(
            select(Shipment)
            .where(
                Shipment.tracking_number != "",
                Shipment.label_created_at.is_not(None),
                Shipment.label_voided_at.is_(None),
                Shipment.status.not_in([S.DELIVERED, S.CANCELLED]),
                or_(Shipment.tracking_checked_at.is_(None), Shipment.tracking_checked_at < cutoff),
            )
            .order_by(Shipment.tracking_checked_at.is_not(None), Shipment.tracking_checked_at)
            .limit(limit)
        )
    )
    done = 0
    for shipment in due:
        try:
            await refresh_tracking(session, shipment.tenant_id, shipment)
            done += 1
        except DomainError as exc:
            log.warning("tracking refresh failed for %s: %s", shipment.number, exc.message)
            shipment.tracking_checked_at = utcnow()  # back off until the next interval
            await session.commit()
    return done
