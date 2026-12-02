"""Stock sync: tell each store (that has it turned on) how many of each product it can still
sell, so it doesn't oversell what's on the shelves.

The number is the product's available stock across every warehouse: on hand minus units sold
on open store orders not yet picked (see service.reserved_for_orders). Products are matched to
the store's products by SKU, for the store's customer only. Only numbers that changed since
the last push are sent; a store without a product's SKU is noted on that product, not an error.
"""

import logging
import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.modules.orders import service as orders
from app.modules.orders.channels import ChannelError, SkuNotFound
from app.modules.orders.models import SalesChannel
from app.modules.warehouse import service as stock
from app.modules.warehouse.models import ChannelStock, Product

log = logging.getLogger(__name__)


@dataclass
class SyncResult:
    sent: int
    unchanged: int
    not_in_store: int
    failed: int


async def sync_channel(
    session: AsyncSession, t: uuid.UUID, channel: SalesChannel, *, force: bool = False
) -> SyncResult:
    products = list(
        await session.scalars(
            select(Product).where(
                Product.tenant_id == t,
                Product.customer_id == channel.customer_id,
                Product.is_active.is_(True),
            )
        )
    )
    levels = await stock.stock_for(session, t, products)
    rows = {
        r.product_id: r
        for r in await session.scalars(
            select(ChannelStock).where(ChannelStock.channel_id == channel.id)
        )
    }
    client = orders.client_for(channel)
    sent = unchanged = missing = failed = 0
    first_error = ""
    for p in products:
        qty = levels[p.id].available
        row = rows.get(p.id)
        if row is None:
            row = ChannelStock(tenant_id=t, channel_id=channel.id, product_id=p.id)
            session.add(row)
        if not force and row.quantity == qty and not row.error:
            unchanged += 1
            continue
        try:
            await client.set_stock(p.sku, qty)  # type: ignore[attr-defined]
            row.quantity, row.error, row.pushed_at = qty, "", utcnow()
            sent += 1
        except SkuNotFound as exc:
            row.error = exc.message[:300]
            row.quantity = None
            missing += 1
        except ChannelError as exc:
            row.error = exc.message[:300]
            failed += 1
            first_error = first_error or exc.message
            if not exc.retryable and "scope" in exc.message.lower():
                break  # the store's keys can't do this at all: no point trying every product
    channel.stock_synced_at = utcnow()
    channel.stock_error = (f"{failed} product(s) not updated: {first_error}" if failed else "")[
        :500
    ]
    await session.commit()
    return SyncResult(sent=sent, unchanged=unchanged, not_in_store=missing, failed=failed)


async def sync_due(session: AsyncSession) -> int:
    """Worker: every store with stock sync on, in one company database. Returns numbers sent."""
    sent = 0
    for channel in list(
        await session.scalars(
            select(SalesChannel).where(
                SalesChannel.is_active.is_(True), SalesChannel.sync_stock.is_(True)
            )
        )
    ):
        try:
            sent += (await sync_channel(session, channel.tenant_id, channel)).sent
        except Exception:  # one store's trouble mustn't stop the others
            log.exception("stock sync failed for store %s", channel.id)
            await session.rollback()
    return sent
