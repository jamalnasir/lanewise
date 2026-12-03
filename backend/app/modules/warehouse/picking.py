"""Pick and pack: a store order becomes a pick list (which bins, how many), is picked by
scanning, and is packed into the order's shipment (then rates and the label as usual; buying
the label sends the tracking number back to the store).

    open ──scan──> picking ──complete──> picked ──pack──> packed
      └──────────────┴─────────cancel────────┘ (picked stock goes back to its bins)

Stock is promised to a pick list when it's made (other lists can't take it) and leaves the
bins when picking is completed.
"""

import uuid
from collections import defaultdict
from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.errors import Conflict, DomainError, NotFound
from app.core.outbox import record_event
from app.modules.orders import service as orders
from app.modules.orders.models import ChannelOrder, OrderStatus, SalesChannel
from app.modules.warehouse import service as stock
from app.modules.warehouse.models import (
    Bin,
    MovementKind,
    PickLine,
    PickList,
    PickStatus,
    Product,
)

ACTIVE = [PickStatus.OPEN, PickStatus.PICKING, PickStatus.PICKED, PickStatus.PACKED]


async def get_pick_list(session: AsyncSession, t: uuid.UUID, pick_id: uuid.UUID) -> PickList:
    pl = await session.scalar(
        select(PickList).where(PickList.tenant_id == t, PickList.id == pick_id)
    )
    if pl is None:
        raise NotFound("Pick list not found")
    return pl


async def lines_of(session: AsyncSession, pl: PickList) -> list[tuple[PickLine, Product, Bin]]:
    rows = await session.execute(
        select(PickLine, Product, Bin)
        .join(Product, Product.id == PickLine.product_id)
        .join(Bin, Bin.id == PickLine.bin_id)
        .where(PickLine.pick_list_id == pl.id)
        .order_by(Bin.code, Product.sku)  # walking order
    )
    return [(line, p, b) for line, p, b in rows.all()]


async def _next_number(session: AsyncSession, t: uuid.UUID) -> str:
    n = await session.scalar(
        select(func.count()).select_from(PickList).where(PickList.tenant_id == t)
    )
    return f"PL-{1001 + int(n or 0)}"


async def create_pick_list(
    session: AsyncSession, t: uuid.UUID, order_id: uuid.UUID, warehouse_id: uuid.UUID
) -> PickList:
    order = await orders.get_order(session, t, order_id)
    if order.status != OrderStatus.OPEN:
        raise DomainError(f"Order {order.number} is {order.status}: nothing to pick")
    active = await session.scalar(
        select(PickList.number).where(
            PickList.tenant_id == t, PickList.order_id == order.id, PickList.status.in_(ACTIVE)
        )
    )
    if active:
        raise Conflict(f"Order {order.number} already has pick list {active}")
    await stock.get_warehouse(session, t, warehouse_id)
    store = await session.get(SalesChannel, order.store_id)
    if store is None:
        raise DomainError("The order's store is gone")

    wanted: dict[str, int] = defaultdict(int)
    for item in order.items:
        wanted[str(item.get("sku") or "").strip()] += int(item.get("quantity") or 0)
    products = {
        p.sku: p
        for p in await session.scalars(
            select(Product).where(
                Product.tenant_id == t,
                Product.customer_id == store.customer_id,
                Product.sku.in_(list(wanted)),
                Product.is_active.is_(True),
            )
        )
    }
    unknown = [sku or "(no SKU)" for sku in wanted if sku not in products]
    if unknown:
        raise DomainError(
            "These items aren't products of this customer in the warehouse yet: "
            + ", ".join(unknown[:10])
        )
    # Kits are picked as their parts.
    products, wanted = await stock.expand_kits(session, t, products, dict(wanted))

    bins = {
        b.id: b
        for b in await session.scalars(
            select(Bin).where(Bin.warehouse_id == warehouse_id, Bin.is_active.is_(True))
        )
    }
    ids = [p.id for p in products.values()]
    levels = await stock.on_hand(session, t, ids)
    allocated = await stock.allocated_by_bin(session, t, ids)

    plan: list[tuple[Product, Bin, int]] = []
    short: list[str] = []
    for sku, qty in wanted.items():
        p = products[sku]
        need = qty
        free = sorted(
            (
                (bins[b], n - allocated.get((p.id, b), 0))
                for b, n in levels.get(p.id, {}).items()
                if b in bins
            ),
            key=lambda pair: pair[0].code,
        )
        for b, n in free:  # bins in walking order
            if need <= 0:
                break
            take = min(n, need)
            if take > 0:
                plan.append((p, b, take))
                need -= take
        if need > 0:
            short.append(f"{sku} (need {qty}, {qty - need} free)")
    if short:
        raise DomainError("Not enough free stock in this warehouse: " + "; ".join(short))

    pl = PickList(
        tenant_id=t,
        number=await _next_number(session, t),
        warehouse_id=warehouse_id,
        customer_id=store.customer_id,
        order_id=order.id,
    )
    session.add(pl)
    await session.flush()
    session.add_all(
        PickLine(tenant_id=t, pick_list_id=pl.id, product_id=p.id, bin_id=b.id, quantity=n)
        for p, b, n in plan
    )
    record_event(
        session, t, "pick_list.created", str(pl.id), {"number": pl.number, "order": order.number}
    )
    await session.commit()
    return pl


@dataclass
class ScanResult:
    line: PickLine
    product: Product
    bin: Bin
    done: bool  # every line fully picked


async def scan(
    session: AsyncSession, t: uuid.UUID, pl: PickList, code: str, quantity: int = 1
) -> ScanResult:
    """A barcode or SKU was scanned (or typed): counts it against the next line that needs it."""
    if pl.status not in (PickStatus.OPEN, PickStatus.PICKING):
        raise DomainError(f"Pick list {pl.number} is {pl.status}")
    code = code.strip()
    rows = await lines_of(session, pl)
    matches = [(ln, p, b) for ln, p, b in rows if code in (p.barcode, p.sku) and code]
    if not matches:
        raise DomainError(f"{code} isn't on pick list {pl.number}")
    todo = [(ln, p, b) for ln, p, b in matches if ln.picked < ln.quantity]
    if not todo:
        raise DomainError(f"All of {matches[0][1].sku} is already picked")
    line, product, bin_ = todo[0]
    if line.picked + quantity > line.quantity:
        raise DomainError(
            f"Only {line.quantity - line.picked} more of {product.sku} from {bin_.code}"
        )
    line.picked += quantity
    pl.status = PickStatus.PICKING
    await session.commit()
    done = all(ln.picked >= ln.quantity for ln, _, _ in rows)
    return ScanResult(line, product, bin_, done)


async def set_picked(
    session: AsyncSession, t: uuid.UUID, pl: PickList, line_id: uuid.UUID, picked: int
) -> None:
    """Without a scanner: set how many were picked for one line."""
    if pl.status not in (PickStatus.OPEN, PickStatus.PICKING):
        raise DomainError(f"Pick list {pl.number} is {pl.status}")
    line = await session.scalar(
        select(PickLine).where(PickLine.pick_list_id == pl.id, PickLine.id == line_id)
    )
    if line is None:
        raise NotFound("Line not found")
    if not 0 <= picked <= line.quantity:
        raise DomainError(f"Picked must be 0 to {line.quantity}")
    line.picked = picked
    pl.status = PickStatus.PICKING
    await session.commit()


async def complete(session: AsyncSession, t: uuid.UUID, pl: PickList) -> PickList:
    """Everything is in the tote: the stock leaves the bins."""
    if pl.status not in (PickStatus.OPEN, PickStatus.PICKING):
        raise DomainError(f"Pick list {pl.number} is {pl.status}")
    rows = await lines_of(session, pl)
    missing = [f"{p.sku} at {b.code}" for ln, p, b in rows if ln.picked < ln.quantity]
    if missing:
        raise DomainError("Still to pick: " + ", ".join(missing[:10]))
    for ln, p, b in rows:
        await stock.move(session, t, p, b, -ln.quantity, MovementKind.PICK, reference=pl.number)
    pl.status = PickStatus.PICKED
    pl.picked_at = utcnow()
    pl.picked_by_name = stock.actor_name()
    record_event(session, t, "pick_list.picked", str(pl.id), {"number": pl.number})
    await session.commit()
    return pl


async def suggested_weight(session: AsyncSession, pl: PickList) -> Decimal:
    rows = await lines_of(session, pl)
    return sum((p.weight_lb * ln.quantity for ln, p, _ in rows), start=Decimal(0))


async def pack(
    session: AsyncSession,
    t: uuid.UUID,
    pl: PickList,
    *,
    weight_lb: int,
    length_in: Decimal | None,
    width_in: Decimal | None,
    height_in: Decimal | None,
) -> PickList:
    """Boxed: the order's shipment is made with the box's weight and size (ready for rates)."""
    if pl.status != PickStatus.PICKED:
        raise DomainError(f"Pick list {pl.number} is {pl.status}: complete the picking first")
    order: ChannelOrder = await orders.get_order(session, t, pl.order_id)
    if order.shipment_id is not None:
        shipment_id = order.shipment_id  # made from the Orders page already
    else:
        shipment = await orders.create_shipment(
            session,
            t,
            order,
            weight_lb=weight_lb,
            length_in=length_in,
            width_in=width_in,
            height_in=height_in,
        )
        shipment_id = shipment.id
    pl.shipment_id = shipment_id
    pl.status = PickStatus.PACKED
    pl.packed_at = utcnow()
    record_event(session, t, "pick_list.packed", str(pl.id), {"number": pl.number})
    await session.commit()
    return pl


async def cancel(session: AsyncSession, t: uuid.UUID, pl: PickList) -> PickList:
    if pl.status == PickStatus.PACKED:
        raise DomainError("This pick list is packed: its stock is in the shipment")
    if pl.status == PickStatus.CANCELLED:
        return pl
    if pl.status == PickStatus.PICKED:  # it left the bins: put it back where it came from
        for ln, p, b in await lines_of(session, pl):
            await stock.move(
                session, t, p, b, ln.quantity, MovementKind.UNPICK, reference=pl.number
            )
    pl.status = PickStatus.CANCELLED
    record_event(session, t, "pick_list.cancelled", str(pl.id), {"number": pl.number})
    await session.commit()
    return pl
