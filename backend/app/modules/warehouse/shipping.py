"""Stock for store orders that ship without a finished pick list.

Buying a label from the Orders page (no pick list, or one not finished yet) still sends the
goods out, so their units leave the shelves when the label is bought:

  - an unfinished pick list for the order: its bins are used and the list is closed;
  - otherwise: the customer's products (matched by SKU) are taken from free stock, from one
    warehouse that has everything if there is one, else from all of them, bins in order.

Items that aren't products in the warehouse are left alone (that customer may not store goods
here). A shortfall never blocks the label, which is bought already: what's there is taken and
the shortfall is recorded. Voiding the label puts the units back into the bins they came from.
Every movement carries the label's reference, so this runs once per label.
"""

import uuid
from collections import defaultdict
from dataclasses import dataclass, field

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.outbox import record_event
from app.modules.insights.models import ReportedException
from app.modules.orders import service as orders
from app.modules.orders.models import SalesChannel
from app.modules.shipments.models import Shipment
from app.modules.warehouse import service as stock
from app.modules.warehouse.models import (
    Bin,
    Movement,
    MovementKind,
    PickLine,
    PickList,
    PickStatus,
    Product,
    Warehouse,
)

TAKEN = "Label bought without picking"
PUT_BACK = "Label voided"
REPORTER = "Warehouse"  # who logged the shortage exception (resolved again by a void)


def reference(shipment: Shipment) -> str:
    return f"{shipment.number} label"[:80]


@dataclass
class Outcome:
    units: int = 0
    short: dict[str, int] = field(default_factory=dict)  # sku -> units that weren't there
    pick_list: str = ""  # an unfinished pick list that was used and closed


async def _net_out(session: AsyncSession, t: uuid.UUID, ref: str) -> dict[tuple, int]:
    """(product, bin) -> units still out under this label's reference."""
    rows = await session.execute(
        select(Movement.product_id, Movement.bin_id, func.sum(Movement.quantity))
        .where(Movement.tenant_id == t, Movement.reference == ref)
        .group_by(Movement.product_id, Movement.bin_id)
    )
    return {(p, b): -int(n) for p, b, n in rows.all() if n and n < 0}


async def _free_bins(
    session: AsyncSession, t: uuid.UUID, products: list[Product]
) -> dict[uuid.UUID, list[tuple[Bin, str, int]]]:
    """product -> [(bin, warehouse code, free units)] in walking order; free = on hand minus
    what other pick lists have promised from that bin."""
    ids = [p.id for p in products]
    levels = await stock.on_hand(session, t, ids)
    allocated = await stock.allocated_by_bin(session, t, ids)
    bin_ids = {b for per in levels.values() for b in per}
    bins: dict[uuid.UUID, tuple[Bin, str]] = {}
    if bin_ids:
        for b, code in (
            await session.execute(
                select(Bin, Warehouse.code)
                .join(Warehouse, Warehouse.id == Bin.warehouse_id)
                .where(Bin.id.in_(bin_ids), Bin.is_active.is_(True), Warehouse.is_active.is_(True))
            )
        ).all():
            bins[b.id] = (b, code)
    out: dict[uuid.UUID, list[tuple[Bin, str, int]]] = {}
    for p in products:
        free = [
            (bins[b][0], bins[b][1], n - allocated.get((p.id, b), 0))
            for b, n in levels.get(p.id, {}).items()
            if b in bins
        ]
        out[p.id] = sorted([x for x in free if x[2] > 0], key=lambda x: (x[1], x[0].code))
    return out


async def label_bought(session: AsyncSession, t: uuid.UUID, shipment: Shipment) -> Outcome | None:
    order = await orders.order_for_shipment(session, t, shipment.id)
    if order is None:
        return None
    lists = list(
        await session.scalars(
            select(PickList).where(
                PickList.tenant_id == t,
                PickList.order_id == order.id,
                PickList.status != PickStatus.CANCELLED,
            )
        )
    )
    if any(pl.status in (PickStatus.PICKED, PickStatus.PACKED) for pl in lists):
        return None  # picked: the units left the bins then
    ref = reference(shipment)
    if await _net_out(session, t, ref):
        return None  # already taken for this label
    store = await session.get(SalesChannel, order.store_id)
    if store is None:
        return None
    wanted: dict[str, int] = defaultdict(int)
    for item in order.items or []:
        sku = str(item.get("sku") or "").strip()
        if sku:
            wanted[sku] += int(item.get("quantity") or 0)
    products = {
        p.sku: p
        for p in await session.scalars(
            select(Product).where(
                Product.tenant_id == t,
                Product.customer_id == store.customer_id,
                Product.sku.in_(list(wanted)),
            )
        )
    }
    if not products:
        return None  # nothing of this order is stored here
    products, wanted = await stock.expand_kits(session, t, products, dict(wanted))  # kit -> parts

    outcome = Outcome()
    plan: list[tuple[Product, Bin, int]] = []
    open_list = next(
        (pl for pl in lists if pl.status in (PickStatus.OPEN, PickStatus.PICKING)), None
    )
    if open_list is not None:
        # Use the bins the pick list chose, then close it so it stops holding that stock.
        lines = list(
            await session.scalars(select(PickLine).where(PickLine.pick_list_id == open_list.id))
        )
        open_list.status = PickStatus.CANCELLED
        await session.flush()
        by_id = {p.id: p for p in products.values()}
        levels = await stock.on_hand(session, t, list(by_id))
        for ln in lines:
            p = by_id.get(ln.product_id)
            if p is None:
                continue
            have = levels.get(p.id, {}).get(ln.bin_id, 0)
            take = min(have, ln.quantity)
            if take:
                plan.append((p, await stock.get_bin(session, t, ln.bin_id), take))
            if take < ln.quantity:
                outcome.short[p.sku] = outcome.short.get(p.sku, 0) + ln.quantity - take
        outcome.pick_list = open_list.number
    else:
        free = await _free_bins(session, t, list(products.values()))
        # One warehouse with everything, if there is one; else take from all of them.
        codes = sorted({code for rows in free.values() for _, code, _ in rows})
        whole = next(
            (
                c
                for c in codes
                if all(
                    sum(n for _, code, n in free[products[s].id] if code == c) >= q
                    for s, q in wanted.items()
                    if s in products
                )
            ),
            None,
        )
        for sku, qty in wanted.items():
            p = products.get(sku)
            if p is None:
                continue
            need = qty
            for b, code, n in free[p.id]:
                if need <= 0:
                    break
                if whole is not None and code != whole:
                    continue
                take = min(n, need)
                plan.append((p, b, take))
                need -= take
            if need > 0:
                outcome.short[sku] = need

    for p, b, n in plan:
        await stock.move(session, t, p, b, -n, MovementKind.PICK, reason=TAKEN, reference=ref)
        outcome.units += n
    if outcome.short:
        missing = ", ".join(f"{n} × {sku}" for sku, n in outcome.short.items())
        session.add(
            ReportedException(
                tenant_id=t,
                shipment_id=shipment.id,
                type="shortage",
                severity="high",
                description=(
                    f"Label bought for order {order.number}, but {missing} "
                    f"{'wasn' if sum(outcome.short.values()) == 1 else 'weren'}'t on the shelves. "
                    "Check the bins or count them, then resolve this."
                )[:2000],
                reported_by=REPORTER,
            )
        )
    record_event(
        session,
        t,
        "order.stock_short" if outcome.short else "order.stock_taken",
        str(order.id),
        {
            "order": order.number,
            "shipment": shipment.number,
            "units": outcome.units,
            "short": outcome.short,
            "pick_list": outcome.pick_list,
        },
    )
    await session.commit()
    return outcome


async def label_voided(session: AsyncSession, t: uuid.UUID, shipment: Shipment) -> int:
    """Puts back what this label took, into the same bins. Returns the units put back."""
    ref = reference(shipment)
    out = await _net_out(session, t, ref)
    units = 0
    for (pid, bid), n in out.items():
        p = await stock.get_product(session, t, pid)
        b = await session.get(Bin, bid)  # even if the bin was retired since
        if b is None:
            continue
        await stock.move(session, t, p, b, n, MovementKind.UNPICK, reason=PUT_BACK, reference=ref)
        units += n
    # The shortage it logged no longer applies.
    shortages = list(
        await session.scalars(
            select(ReportedException).where(
                ReportedException.tenant_id == t,
                ReportedException.shipment_id == shipment.id,
                ReportedException.type == "shortage",
                ReportedException.reported_by == REPORTER,
                ReportedException.status == "open",
            )
        )
    )
    for r in shortages:
        r.status = "resolved"
        r.resolved_by = REPORTER
        r.resolved_at = utcnow()
        r.resolution = "Label voided: the stock it took went back to the bins"
    if units:
        record_event(
            session,
            t,
            "order.stock_returned",
            shipment.number,
            {"shipment": shipment.number, "units": units},
        )
    if units or shortages:
        await session.commit()
    return units
