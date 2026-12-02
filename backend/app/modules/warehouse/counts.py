"""Cycle counts: recount some bins, regularly, so stock stays right without closing the
warehouse for a full stocktake.

Each warehouse sets how often every bin should be counted (count_every_days); bins not counted
for that long are due. A count lists the products expected in its bins; counters enter what
they actually find (blind: the expected numbers aren't shown until it's completed). Completing
compares each count with on-hand stock at that moment, so picks during the count don't create
false differences, and every difference becomes a "count" movement with a reason.
"""

import uuid
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.modules.warehouse import service as stock
from app.modules.warehouse.models import (
    Bin,
    CountLine,
    CountStatus,
    CycleCount,
    MovementKind,
    Product,
    StockLevel,
    Warehouse,
)

MAX_BINS = 200


async def due_bins(session: AsyncSession, t: uuid.UUID, w: Warehouse) -> list[Bin]:
    """Bins never counted, or not counted within the warehouse's schedule, oldest first."""
    q = select(Bin).where(Bin.tenant_id == t, Bin.warehouse_id == w.id, Bin.is_active.is_(True))
    if w.count_every_days > 0:
        cutoff = utcnow() - timedelta(days=w.count_every_days)
        q = q.where((Bin.last_counted_at.is_(None)) | (Bin.last_counted_at < cutoff))
    bins = list(await session.scalars(q))
    return sorted(
        bins, key=lambda b: (b.last_counted_at is not None, b.last_counted_at or 0, b.code)
    )


async def get_count(session: AsyncSession, t: uuid.UUID, count_id: uuid.UUID) -> CycleCount:
    c = await session.scalar(
        select(CycleCount).where(CycleCount.tenant_id == t, CycleCount.id == count_id)
    )
    if c is None:
        raise NotFound("Count not found")
    return c


async def lines_of(session: AsyncSession, c: CycleCount) -> list[tuple[CountLine, Product, Bin]]:
    rows = await session.execute(
        select(CountLine, Product, Bin)
        .join(Product, Product.id == CountLine.product_id)
        .join(Bin, Bin.id == CountLine.bin_id)
        .where(CountLine.count_id == c.id)
        .order_by(Bin.code, Product.sku)
    )
    return [(ln, p, b) for ln, p, b in rows.all()]


async def start(
    session: AsyncSession, t: uuid.UUID, w: Warehouse, bin_ids: list[uuid.UUID] | None
) -> CycleCount:
    """A count of the given bins, or of the bins that are due (up to 200)."""
    if bin_ids:
        bins = list(
            await session.scalars(
                select(Bin).where(
                    Bin.tenant_id == t,
                    Bin.warehouse_id == w.id,
                    Bin.id.in_(bin_ids),
                    Bin.is_active.is_(True),
                )
            )
        )
        if len(bins) != len(set(bin_ids)):
            raise DomainError("Some bins aren't in this warehouse")
    else:
        bins = (await due_bins(session, t, w))[:MAX_BINS]
    if not bins:
        raise DomainError("No bins are due for counting")
    if len(bins) > MAX_BINS:
        raise DomainError(f"Count at most {MAX_BINS} bins at a time")
    open_bins = {
        bid
        for ids in await session.scalars(
            select(CycleCount.bin_ids).where(
                CycleCount.tenant_id == t, CycleCount.status == CountStatus.OPEN
            )
        )
        for bid in ids or []
    }
    if open_bins & {str(b.id) for b in bins}:
        raise DomainError("Some of these bins are already in an open count")
    n = await session.scalar(
        select(func.count()).select_from(CycleCount).where(CycleCount.tenant_id == t)
    )
    c = CycleCount(
        tenant_id=t,
        number=f"CC-{int(n or 0) + 1:04d}",
        warehouse_id=w.id,
        bin_ids=[str(b.id) for b in bins],
    )
    session.add(c)
    await session.flush()
    levels = await session.execute(
        select(StockLevel.product_id, StockLevel.bin_id, StockLevel.quantity).where(
            StockLevel.bin_id.in_([b.id for b in bins]), StockLevel.quantity > 0
        )
    )
    for pid, bid, qty in levels.all():
        session.add(CountLine(tenant_id=t, count_id=c.id, bin_id=bid, product_id=pid, expected=qty))
    record_event(
        session, t, "cycle_count.started", str(c.id), {"number": c.number, "bins": len(bins)}
    )
    await session.commit()
    return c


async def record(
    session: AsyncSession,
    t: uuid.UUID,
    c: CycleCount,
    bin_id: uuid.UUID,
    product_id: uuid.UUID,
    counted: int,
    reason: str = "",
) -> CountLine:
    """What was found: one product in one bin. A product not expected there gets a new line."""
    if c.status != CountStatus.OPEN:
        raise DomainError(f"Count {c.number} is {c.status}")
    if counted < 0:
        raise DomainError("Counted can't be negative")
    if str(bin_id) not in (c.bin_ids or []):
        raise DomainError("That bin isn't part of this count")
    await stock.get_product(session, t, product_id)
    line = await session.scalar(
        select(CountLine).where(
            CountLine.count_id == c.id,
            CountLine.bin_id == bin_id,
            CountLine.product_id == product_id,
        )
    )
    if line is None:
        line = CountLine(
            tenant_id=t, count_id=c.id, bin_id=bin_id, product_id=product_id, expected=0
        )
        session.add(line)
    line.counted = counted
    line.reason = reason.strip()[:200]
    await session.commit()
    return line


@dataclass
class Completed:
    lines: int
    differences: int
    units_off: int


async def complete(session: AsyncSession, t: uuid.UUID, c: CycleCount) -> Completed:
    if c.status != CountStatus.OPEN:
        raise DomainError(f"Count {c.number} is {c.status}")
    rows = await lines_of(session, c)
    left = [f"{p.sku} in {b.code}" for ln, p, b in rows if ln.counted is None]
    if left:
        raise DomainError(
            "Not counted yet: " + ", ".join(left[:10]) + (" ..." if len(left) > 10 else "")
        )
    differences = units = 0
    for ln, p, b in rows:
        current = await session.scalar(
            select(StockLevel.quantity).where(
                StockLevel.product_id == p.id, StockLevel.bin_id == b.id
            )
        )
        ln.expected = int(current or 0)  # compared with stock at completion, not at the start
        diff = int(ln.counted or 0) - ln.expected
        if diff:
            differences += 1
            units += abs(diff)
            await stock.move(
                session,
                t,
                p,
                b,
                diff,
                MovementKind.COUNT,
                reason=ln.reason or "Cycle count",
                reference=c.number,
            )
    now = utcnow()
    bin_ids = [uuid.UUID(x) for x in c.bin_ids or []]
    for b in await session.scalars(select(Bin).where(Bin.id.in_(bin_ids))):
        b.last_counted_at = now
    c.status = CountStatus.COMPLETED
    c.completed_at = now
    c.completed_by_name = stock.actor_name()
    record_event(
        session,
        t,
        "cycle_count.completed",
        str(c.id),
        {"number": c.number, "differences": differences, "units_off": units},
    )
    await session.commit()
    return Completed(lines=len(rows), differences=differences, units_off=units)


async def accuracy(session: AsyncSession, t: uuid.UUID, days: int = 90) -> tuple[int, int]:
    """(lines counted, lines that matched) in counts completed in the last `days`."""
    since = utcnow() - timedelta(days=days)
    rows = await session.execute(
        select(CountLine.expected, CountLine.counted)
        .join(CycleCount, CycleCount.id == CountLine.count_id)
        .where(
            CycleCount.tenant_id == t,
            CycleCount.status == CountStatus.COMPLETED,
            CycleCount.completed_at >= since,
        )
    )
    pairs = rows.all()
    return len(pairs), sum(1 for e, n in pairs if e == n)
