"""Warehouses, bins, products, and stock: every change goes through move(), which writes the
ledger (Movement) and the on-hand level (StockLevel) together and never lets stock go below 0."""

import re
import uuid
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.errors import Conflict, DomainError, NotFound
from app.core.outbox import current_actor, record_event
from app.modules.crm.queries import customer_exists
from app.modules.orders.models import ChannelOrder, OrderStatus, SalesChannel
from app.modules.warehouse.models import (
    Bin,
    Movement,
    MovementKind,
    PickLine,
    PickList,
    PickStatus,
    Product,
    StockLevel,
    Warehouse,
)
from app.modules.workspace.models import Location

CODE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]*$")


# ---------------------------------------------------------------- warehouses and bins


async def list_warehouses(session: AsyncSession, t: uuid.UUID) -> list[tuple[Warehouse, Location]]:
    rows = await session.execute(
        select(Warehouse, Location)
        .join(Location, Location.id == Warehouse.location_id)
        .where(Warehouse.tenant_id == t, Warehouse.is_active.is_(True))
        .order_by(Warehouse.code)
    )
    return [(w, loc) for w, loc in rows.all()]


async def get_warehouse(session: AsyncSession, t: uuid.UUID, warehouse_id: uuid.UUID) -> Warehouse:
    w = await session.scalar(
        select(Warehouse).where(Warehouse.tenant_id == t, Warehouse.id == warehouse_id)
    )
    if w is None or not w.is_active:
        raise NotFound("Warehouse not found")
    return w


async def create_warehouse(
    session: AsyncSession, t: uuid.UUID, location_id: uuid.UUID, code: str, count_every_days: int
) -> Warehouse:
    loc = await session.scalar(
        select(Location).where(Location.tenant_id == t, Location.id == location_id)
    )
    if loc is None or not loc.is_active:
        raise NotFound("Location not found: add it in Settings › Organization first")
    code = code.strip().upper()
    taken = await session.scalar(
        select(Warehouse.id).where(
            Warehouse.tenant_id == t,
            Warehouse.is_active.is_(True),
            (Warehouse.code == code) | (Warehouse.location_id == location_id),
        )
    )
    if taken is not None:
        raise Conflict("That location or code already has a warehouse")
    w = Warehouse(
        tenant_id=t, location_id=location_id, code=code, count_every_days=count_every_days
    )
    session.add(w)
    await session.flush()
    record_event(session, t, "warehouse.created", str(w.id), {"code": code, "name": loc.name})
    await session.commit()
    return w


async def list_bins(session: AsyncSession, t: uuid.UUID, warehouse_id: uuid.UUID) -> list[Bin]:
    return list(
        await session.scalars(
            select(Bin)
            .where(Bin.tenant_id == t, Bin.warehouse_id == warehouse_id, Bin.is_active.is_(True))
            .order_by(Bin.code)
        )
    )


async def add_bins(
    session: AsyncSession, t: uuid.UUID, warehouse_id: uuid.UUID, codes: Iterable[str], zone: str
) -> list[Bin]:
    await get_warehouse(session, t, warehouse_id)
    wanted = list(dict.fromkeys(c.strip().upper() for c in codes if c.strip()))
    bad = [c for c in wanted if not CODE.match(c)]
    if bad:
        raise DomainError(f"Bin codes use letters, digits and - . _ /: {', '.join(bad[:5])}")
    existing = set(
        await session.scalars(
            select(Bin.code).where(Bin.warehouse_id == warehouse_id, Bin.code.in_(wanted))
        )
    )
    made = [
        Bin(tenant_id=t, warehouse_id=warehouse_id, code=c, zone=zone.strip())
        for c in wanted
        if c not in existing
    ]
    session.add_all(made)
    await session.commit()
    return made


def bin_range(prefix: str, start: int, end: int, width: int = 2) -> list[str]:
    """'A-01-', 1, 5 -> A-01-01 ... A-01-05 (at most 500)."""
    if end < start or end - start >= 500:
        raise DomainError("A range makes 1 to 500 bins")
    return [f"{prefix}{i:0{width}d}" for i in range(start, end + 1)]


async def get_bin(session: AsyncSession, t: uuid.UUID, bin_id: uuid.UUID) -> Bin:
    b = await session.scalar(select(Bin).where(Bin.tenant_id == t, Bin.id == bin_id))
    if b is None or not b.is_active:
        raise NotFound("Bin not found")
    return b


async def find_bin(session: AsyncSession, t: uuid.UUID, warehouse_id: uuid.UUID, code: str) -> Bin:
    b = await session.scalar(
        select(Bin).where(
            Bin.tenant_id == t,
            Bin.warehouse_id == warehouse_id,
            Bin.code == code.strip().upper(),
            Bin.is_active.is_(True),
        )
    )
    if b is None:
        raise NotFound(f"No bin {code.strip().upper()} in this warehouse")
    return b


# ---------------------------------------------------------------- products


async def get_product(session: AsyncSession, t: uuid.UUID, product_id: uuid.UUID) -> Product:
    p = await session.scalar(
        select(Product).where(Product.tenant_id == t, Product.id == product_id)
    )
    if p is None:
        raise NotFound("Product not found")
    return p


async def create_product(session: AsyncSession, t: uuid.UUID, **fields) -> Product:
    if not await customer_exists(session, t, fields["customer_id"]):
        raise NotFound("Customer not found")
    fields["sku"] = fields["sku"].strip()
    dup = await session.scalar(
        select(Product.id).where(
            Product.tenant_id == t,
            Product.customer_id == fields["customer_id"],
            Product.sku == fields["sku"],
        )
    )
    if dup is not None:
        raise Conflict(f"This customer already has a product with SKU {fields['sku']}")
    p = Product(tenant_id=t, **fields)
    session.add(p)
    await session.commit()
    return p


async def update_product(session: AsyncSession, t: uuid.UUID, p: Product, **fields) -> Product:
    if "sku" in fields and fields["sku"].strip() != p.sku:
        sku = fields["sku"].strip()
        dup = await session.scalar(
            select(Product.id).where(
                Product.tenant_id == t, Product.customer_id == p.customer_id, Product.sku == sku
            )
        )
        if dup is not None:
            raise Conflict(f"This customer already has a product with SKU {sku}")
        fields["sku"] = sku
    for k, v in fields.items():
        setattr(p, k, v)
    p.stock_changed_at = utcnow()  # low-stock level or SKU changed: stores get re-told
    await session.commit()
    return p


async def find_by_scan(
    session: AsyncSession, t: uuid.UUID, code: str, customer_id: uuid.UUID | None = None
) -> list[Product]:
    """Products whose barcode or SKU is exactly `code` (several customers may share one)."""
    code = code.strip()
    q = select(Product).where(
        Product.tenant_id == t,
        Product.is_active.is_(True),
        (Product.barcode == code) | (Product.sku == code),
    )
    if customer_id is not None:
        q = q.where(Product.customer_id == customer_id)
    return list(await session.scalars(q))


# ---------------------------------------------------------------- the ledger


def actor_name() -> str:
    return current_actor().name[:120]


async def move(
    session: AsyncSession,
    t: uuid.UUID,
    product: Product,
    bin_: Bin,
    delta: int,
    kind: MovementKind,
    *,
    reason: str = "",
    reference: str = "",
) -> Movement:
    """Changes on-hand stock of `product` in `bin_` by `delta` and records why. The caller
    commits (so several moves can be one transaction)."""
    if delta == 0:
        raise DomainError("A stock movement needs a quantity")
    level = await session.scalar(
        select(StockLevel)
        .where(StockLevel.product_id == product.id, StockLevel.bin_id == bin_.id)
        .with_for_update()
    )
    if level is None:
        level = StockLevel(tenant_id=t, product_id=product.id, bin_id=bin_.id, quantity=0)
        session.add(level)
    if level.quantity + delta < 0:
        raise DomainError(
            f"Only {level.quantity} of {product.sku} in bin {bin_.code}, can't take {-delta}"
        )
    level.quantity += delta
    m = Movement(
        tenant_id=t,
        product_id=product.id,
        bin_id=bin_.id,
        kind=kind,
        quantity=delta,
        balance_after=level.quantity,
        reason=reason[:200],
        reference=reference[:80],
        created_by_name=actor_name(),
    )
    session.add(m)
    product.stock_changed_at = utcnow()
    await session.flush()
    return m


@dataclass
class Line:
    product_id: uuid.UUID
    bin_id: uuid.UUID
    quantity: int


async def receive(session: AsyncSession, t: uuid.UUID, lines: list[Line], reference: str) -> int:
    """Stock arriving (a delivery, a return to stock): every line in one go."""
    total = 0
    for line in lines:
        if line.quantity <= 0:
            raise DomainError("Received quantities must be positive")
        p = await get_product(session, t, line.product_id)
        b = await get_bin(session, t, line.bin_id)
        await move(session, t, p, b, line.quantity, MovementKind.RECEIVE, reference=reference)
        total += line.quantity
    record_event(session, t, "stock.received", reference or "-", {"units": total})
    await session.commit()
    return total


async def adjust(
    session: AsyncSession, t: uuid.UUID, line: Line, reason: str, reference: str = ""
) -> Movement:
    """Damage, loss, found stock, corrections: needs a reason."""
    if not reason.strip():
        raise DomainError("Say why the stock changed (damaged, lost, found, ...)")
    p = await get_product(session, t, line.product_id)
    b = await get_bin(session, t, line.bin_id)
    m = await move(
        session, t, p, b, line.quantity, MovementKind.ADJUST, reason=reason, reference=reference
    )
    await session.commit()
    return m


async def transfer(
    session: AsyncSession,
    t: uuid.UUID,
    product_id: uuid.UUID,
    from_bin: uuid.UUID,
    to_bin: uuid.UUID,
    quantity: int,
) -> None:
    if quantity <= 0:
        raise DomainError("Move at least one")
    if from_bin == to_bin:
        raise DomainError("Pick a different bin to move to")
    p = await get_product(session, t, product_id)
    a, b = await get_bin(session, t, from_bin), await get_bin(session, t, to_bin)
    if a.warehouse_id != b.warehouse_id:
        raise DomainError("Both bins must be in the same warehouse")
    ref = f"{a.code} -> {b.code}"
    await move(session, t, p, a, -quantity, MovementKind.TRANSFER, reference=ref)
    await move(session, t, p, b, quantity, MovementKind.TRANSFER, reference=ref)
    await session.commit()


# ---------------------------------------------------------------- how much there is


@dataclass
class Stock:
    on_hand: int = 0
    reserved: int = 0  # sold on open store orders, not picked yet
    allocated: int = 0  # on open pick lists (part of reserved)
    bins: dict[uuid.UUID, int] = field(default_factory=dict)

    @property
    def available(self) -> int:
        return max(0, self.on_hand - self.reserved)


async def on_hand(
    session: AsyncSession, t: uuid.UUID, product_ids: list[uuid.UUID]
) -> dict[uuid.UUID, dict[uuid.UUID, int]]:
    """product -> bin -> quantity (only bins with stock)."""
    out: dict[uuid.UUID, dict[uuid.UUID, int]] = defaultdict(dict)
    if not product_ids:
        return out
    rows = await session.execute(
        select(StockLevel.product_id, StockLevel.bin_id, StockLevel.quantity).where(
            StockLevel.tenant_id == t,
            StockLevel.product_id.in_(product_ids),
            StockLevel.quantity > 0,
        )
    )
    for pid, bid, qty in rows.all():
        out[pid][bid] = qty
    return out


async def allocated_by_bin(
    session: AsyncSession, t: uuid.UUID, product_ids: list[uuid.UUID] | None = None
) -> dict[tuple[uuid.UUID, uuid.UUID], int]:
    """(product, bin) -> quantity promised to open pick lists (not yet taken from the bin)."""
    q = (
        select(PickLine.product_id, PickLine.bin_id, func.sum(PickLine.quantity))
        .join(PickList, PickList.id == PickLine.pick_list_id)
        .where(
            PickLine.tenant_id == t,
            PickList.status.in_([PickStatus.OPEN, PickStatus.PICKING]),
        )
        .group_by(PickLine.product_id, PickLine.bin_id)
    )
    if product_ids is not None:
        q = q.where(PickLine.product_id.in_(product_ids))
    return {(p, b): int(n) for p, b, n in (await session.execute(q)).all()}


async def reserved_for_orders(
    session: AsyncSession, t: uuid.UUID, products: list[Product]
) -> dict[uuid.UUID, int]:
    """Units sold on open store orders that haven't left the shelves yet, per product.

    An order counts from import until its label is bought. Once its pick list is picked the
    units are already off the shelf (on hand went down), so they stop counting."""
    by_key = {(p.customer_id, p.sku): p.id for p in products}
    if not by_key:
        return {}
    customers = {c for c, _ in by_key}
    rows = await session.execute(
        select(ChannelOrder.id, ChannelOrder.items, SalesChannel.customer_id)
        .join(SalesChannel, SalesChannel.id == ChannelOrder.store_id)
        .where(
            ChannelOrder.tenant_id == t,
            ChannelOrder.status == OrderStatus.OPEN,
            SalesChannel.customer_id.in_(customers),
        )
    )
    picked_orders = set(
        await session.scalars(
            select(PickList.order_id).where(
                PickList.tenant_id == t,
                PickList.status.in_([PickStatus.PICKED, PickStatus.PACKED]),
            )
        )
    )
    out: dict[uuid.UUID, int] = defaultdict(int)
    for order_id, items, customer in rows.all():
        if order_id in picked_orders:
            continue
        for item in items or []:
            pid = by_key.get((customer, str(item.get("sku") or "").strip()))
            if pid is not None:
                out[pid] += int(item.get("quantity") or 0)
    return out


async def stock_for(
    session: AsyncSession, t: uuid.UUID, products: list[Product]
) -> dict[uuid.UUID, Stock]:
    ids = [p.id for p in products]
    levels = await on_hand(session, t, ids)
    reserved = await reserved_for_orders(session, t, products)
    allocated = await allocated_by_bin(session, t, ids)
    out: dict[uuid.UUID, Stock] = {}
    for p in products:
        bins = levels.get(p.id, {})
        out[p.id] = Stock(
            on_hand=sum(bins.values()),
            reserved=reserved.get(p.id, 0),
            allocated=sum(n for (pid, _), n in allocated.items() if pid == p.id),
            bins=dict(bins),
        )
    return out


def low_stock(p: Product, s: Stock) -> bool:
    return p.is_active and p.low_stock_at > 0 and s.available <= p.low_stock_at


def money(v: Decimal | float | int | None) -> Decimal:
    return Decimal(str(v or 0)).quantize(Decimal("0.01"))
