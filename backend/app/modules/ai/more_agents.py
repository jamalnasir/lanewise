"""Finders for the warehouse, commerce and account agents: stock, returns, orders, cold chain,
inbox, account, credit and customs. They work like the finders in agents.py: plain queries,
thresholds from the agent's guardrails, one Candidate per situation, and a dedupe key that
stays the same while the situation does (so an open suggestion isn't posted twice and expires
when the situation goes away).

None of them buys a label or moves money: label buying and topping up credit stay manual.
"""

import uuid
from collections import defaultdict
from datetime import datetime, timedelta
from decimal import Decimal
from urllib.parse import quote

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.modules.ai import policy
from app.modules.ai.agents import Candidate, _customer_names, _when, signoff
from app.modules.ai.models import AISettings
from app.modules.shipments.models import Shipment
from app.modules.shipments.models import ShipmentStatus as S

LIVE = (S.PICKED_UP, S.IN_TRANSIT, S.OUT_FOR_DELIVERY)
NOT_PICKED_UP = (S.DRAFT, S.BOOKED, S.ASSIGNED)
MAX_PER_KIND = 20  # keeps a bad day from flooding the queue


def _ago(dt: datetime, now: datetime) -> str:
    minutes = max(0, int((now - dt).total_seconds() // 60))
    if minutes < 60:
        return f"{minutes} min"
    hours = minutes // 60
    if hours < 48:
        return f"{hours} h"
    return f"{hours // 24} days"


def _plural(n: int, word: str, many: str | None = None) -> str:
    return f"{n} {word if n == 1 else (many or word + 's')}"


def _money(v: Decimal | float, currency: str = "USD") -> str:
    sign = "$" if currency.upper() == "USD" else f"{currency.upper()} "
    return f"{sign}{Decimal(str(v)):,.2f}"


def _week(now: datetime) -> str:
    year, week, _ = now.isocalendar()
    return f"{year}w{week:02d}"


# ---------------------------------------------------------------- stock


async def find_stock(
    session: AsyncSession, t: uuid.UUID, now: datetime, row: AISettings | None = None
) -> list[Candidate]:
    from app.modules.warehouse import counts
    from app.modules.warehouse import service as wh
    from app.modules.warehouse.models import PickList, PickStatus, Product, Warehouse

    out: list[Candidate] = []
    products = list(
        await session.scalars(
            select(Product).where(
                Product.tenant_id == t, Product.is_active.is_(True), Product.low_stock_at > 0
            )
        )
    )
    if products:
        stock = await wh.stock_for(session, t, products)
        low = [(p, stock[p.id]) for p in products if p.id in stock and wh.low_stock(p, stock[p.id])]
        low.sort(key=lambda x: (x[1].available, x[0].sku))
        for p, s in low[:MAX_PER_KIND]:
            out.append(
                Candidate(
                    agent="stock",
                    kind="low_stock",
                    dedupe_key=f"lowstock:{p.id}",  # stays while it's low, expires on restock
                    href=f"/warehouse?low=1&q={quote(p.sku)}",
                    ref=p.sku,
                    title=f"{p.sku} is low: {s.available} available",
                    body=(
                        f"{p.name} ({p.sku}) has {s.available} available"
                        + (
                            f" ({s.on_hand} on hand, {s.reserved} sold on open orders)"
                            if s.reserved
                            else ""
                        )
                        + f", at or below its low-stock level of {p.low_stock_at}. "
                        "Reorder or receive stock before open orders run short."
                    ),
                    impact="Out of stock" if s.available == 0 else f"{s.available} left",
                    facts={
                        "sku": p.sku,
                        "product": p.name,
                        "available": s.available,
                        "on_hand": s.on_hand,
                        "reserved_for_orders": s.reserved,
                        "low_stock_level": p.low_stock_at,
                    },
                )
            )

    min_on, min_bins = policy.guardrail(row, "stock", "min_due_bins")
    for w in await session.scalars(
        select(Warehouse).where(Warehouse.tenant_id == t, Warehouse.is_active.is_(True))
    ):
        due = await counts.due_bins(session, t, w)
        if not due or (min_on and len(due) < int(min_bins)):
            continue
        never = sum(1 for b in due if b.last_counted_at is None)
        out.append(
            Candidate(
                agent="stock",
                kind="start_cycle_count",
                dedupe_key=f"count:{w.id}:{_week(now)}",  # at most once a week per warehouse
                href="/warehouse?tab=counts",
                ref=w.code,
                title=f"Start a cycle count in {w.code}: {_plural(len(due), 'bin')} due",
                body=(
                    f"{_plural(len(due), 'bin')} in {w.code} "
                    + ("haven't been counted" if never == len(due) else "are due for counting")
                    + (f" ({never} never counted)" if 0 < never < len(due) else "")
                    + (
                        f" on its {w.count_every_days}-day schedule"
                        if w.count_every_days > 0
                        else ""
                    )
                    + ". Approving starts a count of "
                    + ("them" if len(due) <= counts.MAX_BINS else f"the first {counts.MAX_BINS}")
                    + " for the team to scan."
                ),
                impact=_plural(len(due), "bin") + " due",
                action={"type": "start_cycle_count", "warehouse_id": str(w.id)},
                facts={
                    "warehouse": w.code,
                    "bins_due": len(due),
                    "never_counted": never,
                    "count_every_days": w.count_every_days,
                },
            )
        )

    hours_on, hours = policy.guardrail(row, "stock", "stale_pick_hours")
    if hours_on:
        cutoff = now - timedelta(hours=int(hours))
        stale = list(
            await session.scalars(
                select(PickList)
                .where(
                    PickList.tenant_id == t,
                    PickList.status.in_((PickStatus.OPEN, PickStatus.PICKING)),
                    PickList.created_at < cutoff,
                )
                .order_by(PickList.created_at)
                .limit(MAX_PER_KIND)
            )
        )
        for pl in stale:
            started = pl.status == PickStatus.PICKING
            out.append(
                Candidate(
                    agent="stock",
                    kind="stale_pick",
                    dedupe_key=f"pick:{pl.id}:{pl.status}",
                    href=f"/warehouse/pick/{pl.id}",
                    ref=pl.number,
                    title=f"Pick list {pl.number} has waited {_ago(pl.created_at, now)}",
                    body=(
                        f"{pl.number} was created {_ago(pl.created_at, now)} ago and "
                        + ("is still being picked" if started else "nobody has started it")
                        + ". Its stock stays reserved until it's picked or cancelled."
                    ),
                    impact="Order waiting",
                    facts={
                        "pick_list": pl.number,
                        "status": str(pl.status),
                        "waiting": _ago(pl.created_at, now),
                    },
                )
            )
    return out


# ---------------------------------------------------------------- returns

REASON_TEXT = {
    "damaged": "arrived damaged",
    "wrong_item": "wrong item sent",
    "not_as_described": "not as described",
    "doesnt_fit": "doesn't fit",
    "no_longer_needed": "no longer needed",
    "other": "other reason",
}
# Our fault, so the return is normally accepted.
OUR_FAULT = {"damaged", "wrong_item", "not_as_described"}


async def find_returns(
    session: AsyncSession, t: uuid.UUID, now: datetime, row: AISettings | None = None
) -> list[Candidate]:
    from app.modules.returns import service as returns
    from app.modules.returns.models import ReturnRequest, ReturnStatus

    out: list[Candidate] = []
    wait_on, wait_hours = policy.guardrail(row, "returns", "review_hours")
    q = select(ReturnRequest).where(
        ReturnRequest.tenant_id == t, ReturnRequest.status == ReturnStatus.REQUESTED
    )
    if wait_on:
        q = q.where(ReturnRequest.created_at < now - timedelta(hours=int(wait_hours)))
    waiting = list(await session.scalars(q.order_by(ReturnRequest.created_at).limit(MAX_PER_KIND)))
    originals = (
        {
            s.id: s
            for s in await session.scalars(
                select(Shipment).where(Shipment.id.in_({r.shipment_id for r in waiting}))
            )
        }
        if waiting
        else {}
    )
    for r in waiting:
        original = originals.get(r.shipment_id)
        reason = str(r.reason)
        why = REASON_TEXT.get(reason, reason.replace("_", " "))
        ends = returns.return_window_ends(original) if original else None
        late = ends is not None and ends < now
        qty = sum(int(i.get("quantity", 0)) for i in (r.items or []))
        accept = reason in OUR_FAULT and not late
        note = f" “{r.notes.strip()[:200]}”" if r.notes.strip() else ""
        out.append(
            Candidate(
                agent="returns",
                kind="review_return",
                dedupe_key=f"return:{r.id}",
                href="/returns",
                ref=r.number,
                title=(
                    f"Approve {r.number}: {why}"
                    if accept
                    else f"Review {r.number}: {why}" + (", past the return window" if late else "")
                ),
                body=(
                    f"{r.number} for {original.number if original else 'a shipment'} "
                    f"({_plural(qty, 'item')}) has waited {_ago(r.created_at, now)} for a "
                    f"decision. Reason: {why}.{note} "
                    + (
                        "That's on our side, so accepting it is usual. Approving creates the "
                        "return shipment as a draft; the label is still bought by a person."
                        if accept
                        else "The return window ended "
                        f"{ends:%b} {ends.day}; decide whether to make an exception."
                        if late and ends
                        else "Check it on the Returns page and approve or reject it."
                    )
                ),
                impact=f"Waiting {_ago(r.created_at, now)}",
                # Only the clear cases carry an action; the rest need a person's judgement.
                action={"type": "approve_return", "return_id": str(r.id)} if accept else {},
                facts={
                    "return": r.number,
                    "shipment": original.number if original else None,
                    "reason": why,
                    "buyer_note": r.notes[:300],
                    "items": qty,
                    "waiting": _ago(r.created_at, now),
                    "past_return_window": late,
                },
            )
        )

    days_on, days = policy.guardrail(row, "returns", "not_received_days")
    if days_on:
        cutoff = now - timedelta(days=int(days))
        lost = list(
            await session.scalars(
                select(ReturnRequest)
                .where(
                    ReturnRequest.tenant_id == t,
                    ReturnRequest.status == ReturnStatus.LABEL_CREATED,
                    func.coalesce(ReturnRequest.label_emailed_at, ReturnRequest.updated_at)
                    < cutoff,
                )
                .limit(MAX_PER_KIND)
            )
        )
        for r in lost:
            since = r.label_emailed_at or r.updated_at
            out.append(
                Candidate(
                    agent="returns",
                    kind="return_not_received",
                    dedupe_key=f"notreceived:{r.id}",
                    href="/returns?status=label_created",
                    ref=r.number,
                    title=f"{r.number} not back after {_ago(since, now)}",
                    body=(
                        f"The return label for {r.number} went out {_ago(since, now)} ago and "
                        "the parcel hasn't been received. Check its tracking, or remind the "
                        "buyer to send it."
                    ),
                    impact="Return outstanding",
                    facts={"return": r.number, "label_sent": _ago(since, now) + " ago"},
                )
            )
    return out


# ---------------------------------------------------------------- orders


async def find_orders(
    session: AsyncSession, t: uuid.UUID, now: datetime, row: AISettings | None = None
) -> list[Candidate]:
    from app.modules.orders.models import ChannelOrder, FulfillmentStatus, OrderStatus, SalesChannel

    out: list[Candidate] = []
    stores = {
        s.id: s
        for s in await session.scalars(select(SalesChannel).where(SalesChannel.tenant_id == t))
    }
    hours_on, hours = policy.guardrail(row, "orders", "unshipped_hours")
    if hours_on:
        cutoff = now - timedelta(hours=int(hours))
        late = list(
            await session.scalars(
                select(ChannelOrder)
                .where(
                    ChannelOrder.tenant_id == t,
                    ChannelOrder.status == OrderStatus.OPEN,
                    ChannelOrder.placed_at < cutoff,
                )
                .order_by(ChannelOrder.placed_at)
            )
        )
        by_store: dict[uuid.UUID, list] = defaultdict(list)
        for o in late:
            by_store[o.store_id].append(o)
        for store_id, orders in by_store.items():
            store = stores.get(store_id)
            name = store.name if store else "a store"
            oldest = orders[0]
            listed = ", ".join(o.number for o in orders[:5])
            out.append(
                Candidate(
                    agent="orders",
                    kind="unshipped_orders",
                    # Changes when the oldest one ships, so the count stays current.
                    dedupe_key=f"unshipped:{store_id}:{oldest.id}",
                    href="/orders?status=open",
                    ref=name,
                    title=f"{_plural(len(orders), 'order')} from {name} not shipped",
                    body=(
                        f"{_plural(len(orders), 'order')} from {name} "
                        f"{'has' if len(orders) == 1 else 'have'} waited more than "
                        f"{int(hours)} h to ship: {listed}"
                        + (f" and {len(orders) - 5} more" if len(orders) > 5 else "")
                        + f". The oldest was placed {_ago(oldest.placed_at, now)} ago."
                    ),
                    impact=f"Oldest {_ago(oldest.placed_at, now)}",
                    facts={
                        "store": name,
                        "orders": len(orders),
                        "oldest_waiting": _ago(oldest.placed_at, now),
                        "numbers": [o.number for o in orders[:10]],
                    },
                )
            )

    failed = list(
        await session.scalars(
            select(ChannelOrder)
            .where(
                ChannelOrder.tenant_id == t,
                ChannelOrder.fulfillment_status == FulfillmentStatus.FAILED,
                ChannelOrder.shipment_id.is_not(None),
            )
            .limit(MAX_PER_KIND)
        )
    )
    for o in failed:
        store = stores.get(o.store_id)
        name = store.name if store else "the store"
        out.append(
            Candidate(
                agent="orders",
                kind="retry_fulfillment",
                dedupe_key=f"fulfil:{o.id}:{o.updated_at:%Y%m%d%H%M}",
                href=f"/orders?status=all&q={quote(o.number)}",
                ref=o.number,
                title=f"Send tracking for {o.number} to {name} again",
                body=(
                    f"The tracking number for order {o.number} didn't reach {name}"
                    + (f" ({o.fulfillment_error[:160]})" if o.fulfillment_error else "")
                    + ". The buyer won't see it shipped until it does. Approving tries again."
                ),
                impact="Buyer can't see tracking",
                action={"type": "retry_fulfillment", "order_id": str(o.id)},
                facts={"order": o.number, "store": name, "error": o.fulfillment_error[:300]},
            )
        )

    for store in stores.values():
        if not store.is_active or not store.last_error:
            continue
        error_id = uuid.uuid5(uuid.NAMESPACE_URL, store.last_error).hex[:12]
        out.append(
            Candidate(
                agent="orders",
                kind="store_sync_error",
                dedupe_key=f"storesync:{store.id}:{error_id}",  # a new error is a new alert
                href="/settings/integrations",
                ref=store.name,
                title=f"{store.name} isn't syncing",
                body=(
                    f"The last sync with {store.name} failed: {store.last_error[:240]}. New "
                    "orders won't arrive until it's fixed in Settings > Integrations."
                ),
                impact="Orders not arriving",
                facts={"store": store.name, "error": store.last_error[:300]},
            )
        )
    return out


# ---------------------------------------------------------------- cold chain


async def find_coldchain(
    session: AsyncSession,
    t: uuid.UUID,
    now: datetime,
    company: str,
    row: AISettings | None = None,
) -> list[Candidate]:
    from app.modules.crm.models import Customer
    from app.modules.iot.models import Device, Excursion

    out: list[Candidate] = []
    live = {
        s.id: s
        for s in await session.scalars(
            select(Shipment).where(Shipment.tenant_id == t, Shipment.status.in_(LIVE))
        )
    }
    if not live:
        return out
    excursions = list(
        await session.scalars(
            select(Excursion)
            .where(
                Excursion.tenant_id == t,
                Excursion.shipment_id.in_(live),
                Excursion.ended_at.is_(None),
            )
            .order_by(Excursion.started_at)
        )
    )
    email_on, email_after = policy.guardrail(row, "coldchain", "email_after_minutes")
    customers = (
        {
            c.id: c
            for c in await session.scalars(
                select(Customer)
                .where(Customer.id.in_({live[e.shipment_id].customer_id for e in excursions}))
                .options(selectinload(Customer.contacts))
            )
        }
        if excursions
        else {}
    )
    for e in excursions:
        s = live[e.shipment_id]
        side = "above" if e.direction == "high" else "below"
        minutes = int((now - e.started_at).total_seconds() // 60)
        facts = {
            "shipment": s.number,
            "range_c": f"{s.temp_min_c} to {s.temp_max_c}",
            "limit_c": float(e.limit_c),
            "worst_c": float(e.worst_c),
            "direction": side,
            "minutes": minutes,
        }
        out.append(
            Candidate(
                agent="coldchain",
                kind="temperature_excursion",
                dedupe_key=f"excursion:{e.id}",
                href=f"/shipments/{s.id}",
                ref=s.number,
                title=f"{s.number} is {side} its temperature range",
                body=(
                    f"The sensor on {s.number} has read {side} {e.limit_c} °C for "
                    f"{_ago(e.started_at, now)} (worst {e.worst_c} °C). Ask the driver to check "
                    "the reefer setting and doors."
                ),
                impact=f"{_ago(e.started_at, now)} out of range",
                facts=facts,
            )
        )
        if not email_on or minutes < int(email_after):
            continue
        c = customers.get(s.customer_id)
        contact = (
            next((x for x in c.contacts if x.is_primary and x.email), None)
            or next((x for x in c.contacts if x.email), None)
            if c
            else None
        )
        if c is None or contact is None:
            continue
        first = contact.name.split(" ")[0] if contact.name else "there"
        ref = s.customer_reference or s.number
        out.append(
            Candidate(
                agent="coldchain",
                kind="cold_chain_email",
                dedupe_key=f"coldmail:{e.id}",
                href=f"/shipments/{s.id}",
                ref=s.number,
                title=f"Tell {contact.name} at {c.name} about {s.number}'s temperature",
                body=(
                    f"Hi {first},\n\nThe temperature sensor on {ref} has been reading {side} "
                    f"the agreed range ({s.temp_min_c} to {s.temp_max_c} °C) for about "
                    f"{_ago(e.started_at, now)}, at worst {e.worst_c} °C. Our team is working "
                    "with the driver to bring it back into range, and we'll send you the full "
                    f"temperature record on delivery.\n\n{signoff(company)}"
                ),
                impact="Customer informed",
                action={
                    "type": "email_customer",
                    "customer_id": str(c.id),
                    "contact_id": str(contact.id),
                    "to": contact.email,
                    "subject": f"Temperature alert for {ref}",
                },
                facts={
                    **facts,
                    "company": company,
                    "customer": c.name,
                    "contact_first_name": first,
                    "reference": ref,
                    "situation": f"temperature {side} range",
                },
            )
        )

    devices = list(
        await session.scalars(
            select(Device).where(
                Device.tenant_id == t,
                Device.is_active.is_(True),
                Device.shipment_id.in_(live),
            )
        )
    )
    for d in devices:
        s = live[d.shipment_id]  # type: ignore[index]
        problems = []
        if d.offline_since is not None:
            problems.append(f"offline for {_ago(d.offline_since, now)}")
        if d.low_battery_since is not None:
            problems.append(f"battery low ({d.last_battery_pct}%)")
        if not problems:
            continue
        out.append(
            Candidate(
                agent="coldchain",
                kind="sensor_issue",
                dedupe_key=f"sensor:{d.id}:{s.id}:{bool(d.offline_since)}:{bool(d.low_battery_since)}",
                href=f"/shipments/{s.id}",
                ref=s.number,
                title=f"Sensor on {s.number} is {' and '.join(problems)}",
                body=(
                    f"{d.name} on {s.number} is {' and '.join(problems)}, so the load's "
                    "temperature isn't being watched. Ask the driver to check it."
                ),
                impact="Load not monitored",
                facts={"sensor": d.name, "shipment": s.number, "problems": problems},
            )
        )
    return out


# ---------------------------------------------------------------- inbox


async def find_inbox(
    session: AsyncSession,
    t: uuid.UUID,
    now: datetime,
    company: str,
    row: AISettings | None = None,
) -> list[Candidate]:
    from app.modules.inbox import service as inbox
    from app.modules.inbox.models import (
        Channel,
        Conversation,
        ConversationKind,
        ConversationStatus,
        Direction,
        Message,
    )

    wait_on, wait = policy.guardrail(row, "inbox", "reply_after_minutes")
    q = select(Conversation).where(
        Conversation.tenant_id == t,
        Conversation.status == ConversationStatus.OPEN,
        Conversation.kind == ConversationKind.CUSTOMER,
        Conversation.channel == Channel.EMAIL,
    )
    if wait_on:
        q = q.where(Conversation.last_message_at < now - timedelta(minutes=int(wait)))
    threads = list(await session.scalars(q.order_by(Conversation.last_message_at).limit(50)))
    tz = await inbox.company_zone(session, t)
    out: list[Candidate] = []
    for c in threads:
        last = await session.scalar(
            select(Message)
            .where(
                Message.conversation_id == c.id,
                Message.direction.in_((Direction.IN, Direction.OUT)),
            )
            .order_by(Message.sent_at.desc())
            .limit(1)
        )
        if last is None or last.direction != Direction.IN:
            continue  # we spoke last, or nothing to answer
        ctx = await inbox.load_context(session, t, c)
        if ctx.contact is None or not ctx.contact.email:
            continue
        text = inbox.rules_draft(ctx, "professional", signoff(company), tz)
        base = c.subject or "Your shipment"
        subject = base if base.lower().startswith("re:") else f"Re: {base}"
        out.append(
            Candidate(
                agent="inbox",
                kind="reply_message",
                dedupe_key=f"reply:{c.id}:{last.id}",  # a new message from them is a new draft
                href=f"/inbox?c={c.id}",
                ref=c.name[:60] or ctx.contact.name,
                title=f"Reply to {ctx.contact.name}"
                + (f" at {ctx.customer.name}" if ctx.customer else "")
                + f": waiting {_ago(last.sent_at, now)}",
                body=text,
                impact=f"Waiting {_ago(last.sent_at, now)}",
                action={
                    "type": "reply_message",
                    "conversation_id": str(c.id),
                    "customer_id": str(c.customer_id) if c.customer_id else None,
                    "contact_id": str(ctx.contact.id),
                    "shipment_id": str(ctx.shipment.id) if ctx.shipment else None,
                    "shipment_number": ctx.shipment.number if ctx.shipment else "",
                    "to": ctx.contact.email,
                    "subject": subject[:200],
                },
                facts={
                    **inbox._facts(ctx, tz),
                    "company": company,
                    "their_message": last.body[:800],
                    "waiting": _ago(last.sent_at, now),
                },
            )
        )
        if len(out) >= MAX_PER_KIND:
            break
    return out


# ---------------------------------------------------------------- accounts


async def find_account(
    session: AsyncSession, t: uuid.UUID, now: datetime, row: AISettings | None = None
) -> list[Candidate]:
    from app.modules.crm.models import Customer, CustomerContract, CustomerStatus

    out: list[Candidate] = []
    today = now.date()
    days_on, days = policy.guardrail(row, "account", "renewal_days")
    if days_on:
        contracts = list(
            await session.scalars(
                select(CustomerContract).where(
                    CustomerContract.tenant_id == t,
                    CustomerContract.renews_on.is_not(None),
                    CustomerContract.renews_on >= today,
                    CustomerContract.renews_on <= today + timedelta(days=int(days)),
                )
            )
        )
        names = await _customer_names(session, t, {k.customer_id for k in contracts})
        for k in contracts:
            left = (k.renews_on - today).days  # type: ignore[operator]
            renews = f"{k.renews_on:%b} {k.renews_on.day}, {k.renews_on.year}"
            who = names.get(k.customer_id, "a customer")
            out.append(
                Candidate(
                    agent="account",
                    kind="contract_renewal",
                    dedupe_key=f"renewal:{k.id}:{k.renews_on}",
                    href=f"/customers/{k.customer_id}",
                    ref=who,
                    title=f"{who}'s {k.name} renews "
                    + ("today" if left == 0 else f"in {_plural(left, 'day')}"),
                    body=(
                        f"{k.name} with {who} renews on {renews}. Review the "
                        "rates and service with them before it does."
                    ),
                    impact="Renewal due",
                    facts={"customer": who, "contract": k.name, "days_left": left},
                )
            )

    health_on, health = policy.guardrail(row, "account", "health_below")
    drop_on, drop_pct = policy.guardrail(row, "account", "volume_drop_pct")
    customers = list(
        await session.scalars(
            select(Customer).where(
                Customer.tenant_id == t, Customer.status != CustomerStatus.CHURNED
            )
        )
    )
    counts: dict[uuid.UUID, tuple[int, int]] = {}
    if drop_on and customers:
        recent_from, prev_from = now - timedelta(days=30), now - timedelta(days=60)
        rows = await session.execute(
            select(
                Shipment.customer_id,
                func.count().filter(Shipment.created_at >= recent_from),
                func.count().filter(Shipment.created_at < recent_from),
            )
            .where(
                Shipment.tenant_id == t,
                Shipment.created_at >= prev_from,
                Shipment.status != S.CANCELLED,
            )
            .group_by(Shipment.customer_id)
        )
        counts = {cid: (int(a), int(b)) for cid, a, b in rows.all()}
    for c in customers:
        reasons = []
        if health_on and c.health_score < int(health):
            reasons.append(f"health score {c.health_score}")
        if c.status == CustomerStatus.AT_RISK:
            reasons.append("marked at risk")
        recent, before = counts.get(c.id, (0, 0))
        dropped = drop_on and before >= 5 and recent <= before * (100 - int(drop_pct)) / 100
        if dropped:
            pct = round((before - recent) / before * 100)
            reasons.append(f"{recent} loads in the last 30 days, down {pct}% from {before}")
        if not reasons:
            continue
        owner = f" ({c.account_owner} owns the account)" if c.account_owner else ""
        out.append(
            Candidate(
                agent="account",
                kind="account_at_risk",
                dedupe_key=f"risk:{c.id}:{_week(now)}",  # at most once a week per customer
                href=f"/customers/{c.id}",
                ref=c.name,
                title=f"Check in with {c.name}",
                body=(
                    f"{c.name}: {'; '.join(reasons)}{owner}. A call now is cheaper than "
                    "winning them back later."
                ),
                impact="Account at risk",
                facts={
                    "customer": c.name,
                    "reasons": reasons,
                    "account_owner": c.account_owner,
                    "loads_last_30_days": recent,
                    "loads_30_days_before": before,
                },
            )
        )
    return out[: MAX_PER_KIND * 2]


# ---------------------------------------------------------------- credit


async def find_credit(
    session: AsyncSession, t: uuid.UUID, now: datetime, row: AISettings | None = None
) -> list[Candidate]:
    """Warns before the prepaid Lanewise credit runs out. Never tops it up."""
    from app.modules.billing import service as billing
    from app.modules.billing.models import EntryKind, WalletEntry

    w = await billing.wallet(session, t)
    balance = Decimal(w.balance)
    since = now - timedelta(days=14)
    spent = await session.scalar(
        select(func.coalesce(func.sum(WalletEntry.amount), 0)).where(
            WalletEntry.tenant_id == t,
            WalletEntry.kind.in_((str(EntryKind.LABEL_FEE), str(EntryKind.LABEL_REFUND))),
            WalletEntry.created_at >= since,
        )
    )
    per_day = max(Decimal(0), -Decimal(str(spent or 0))) / 14  # fees are negative entries
    if per_day <= 0:
        # No paid labels lately (a new workspace, or only sandbox carriers): nothing will stop.
        return []
    days_on, days = policy.guardrail(row, "credit", "days_left")
    days_left = int(balance / per_day)
    low = balance <= Decimal(w.low_balance_alert or 0)
    soon = days_on and days_left <= int(days)
    if not (low or soon):
        return []
    usage = (
        f"At the last 14 days' rate ({_money(per_day, w.currency)} a day in label fees) that "
        f"lasts about {_plural(days_left, 'day')}."
    )
    return [
        Candidate(
            agent="credit",
            kind="low_credit",
            dedupe_key=f"credit:{now.date().isoformat()}",  # at most once a day
            href="/settings/billing",
            ref=_money(balance, w.currency),
            title=f"Lanewise credit is {_money(balance, w.currency)}: about "
            f"{_plural(days_left, 'day')} left",
            body=(
                f"Your prepaid credit is {_money(balance, w.currency)}. {usage} Labels can't be "
                "bought once it runs out. Add credit in Settings > Billing; nothing is charged "
                "automatically. Postage itself is billed by your carriers."
            ),
            impact="Labels stop at zero",
            facts={
                "balance": float(balance),
                "currency": w.currency,
                "fees_per_day": float(round(per_day, 2)),
                "days_left": days_left,
                "below_alert_level": low,
            },
        )
    ]


# ---------------------------------------------------------------- customs


async def find_customs(
    session: AsyncSession, t: uuid.UUID, now: datetime, row: AISettings | None = None
) -> list[Candidate]:
    from app.modules.customs import service as customs
    from app.modules.customs.models import CustomsDeclaration

    ahead_on, ahead = policy.guardrail(row, "customs", "lookahead_hours")
    q = select(Shipment).where(
        Shipment.tenant_id == t,
        Shipment.status.in_(NOT_PICKED_UP),
        Shipment.origin_country != Shipment.destination_country,
    )
    if ahead_on:
        q = q.where(Shipment.pickup_window_start <= now + timedelta(hours=int(ahead)))
    loads = [s for s in await session.scalars(q.order_by(Shipment.pickup_window_start))]
    loads = [s for s in loads if customs.required_for(s)]
    if not loads:
        return []
    decls = {
        d.shipment_id: d
        for d in await session.scalars(
            select(CustomsDeclaration)
            .where(CustomsDeclaration.shipment_id.in_([s.id for s in loads]))
            .options(selectinload(CustomsDeclaration.items))
        )
    }
    out = []
    for s in loads[:MAX_PER_KIND]:
        d = decls.get(s.id)
        if d is None:
            problem, key = "has no customs declaration", "none"
        else:
            missing = [i for i in d.items if not i.hs_code.strip()]
            if d.items and not missing:
                continue
            problem = (
                "has a customs declaration with no items"
                if not d.items
                else f"is missing HS codes on {_plural(len(missing), 'item')}"
            )
            key = "items" if not d.items else f"hs{len(missing)}"
        out.append(
            Candidate(
                agent="customs",
                kind="customs_missing",
                dedupe_key=f"customs:{s.id}:{key}",
                href=f"/shipments/{s.id}",
                ref=s.number,
                title=f"{s.number} {problem}",
                body=(
                    f"{s.number} goes from {s.origin_country} to {s.destination_country} and "
                    f"picks up {_when(s.pickup_window_start, now)}, but it {problem}. Without it "
                    "the label can't be bought and the load can be held at the border."
                ),
                impact="Border hold risk",
                facts={
                    "shipment": s.number,
                    "from": s.origin_country,
                    "to": s.destination_country,
                    "pickup": _when(s.pickup_window_start, now),
                    "problem": problem,
                },
            )
        )
    return out
