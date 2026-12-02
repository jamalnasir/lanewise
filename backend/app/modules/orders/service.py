"""Sales channels (Shopify, WooCommerce, Magento): connecting stores, order import,
order -> shipment, and tracking write-back. The platform-specific part is in the adapters
(app.modules.orders.channels)."""

import logging
import math
import uuid
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal

import httpx
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crypto import seal_json, unseal_json
from app.core.db import utcnow
from app.core.errors import Conflict, DomainError, NotFound
from app.core.outbox import record_event
from app.modules.crm.queries import customer_exists
from app.modules.customs import service as customs_service
from app.modules.customs.schemas import CustomsIn, CustomsItemIn
from app.modules.orders.channels import (
    CREDENTIALS,
    LABELS,
    ChannelClient,
    ChannelError,
    RemoteOrder,
    make_client,
)
from app.modules.orders.models import (
    ChannelOrder,
    FulfillmentStatus,
    OrderStatus,
    Platform,
    SalesChannel,
)
from app.modules.shipments import service as shipments
from app.modules.shipments.models import Shipment
from app.modules.shipments.schemas import ShipmentCreate, StopIn

log = logging.getLogger(__name__)
# The encryption purpose for every platform's keys (named when Shopify was the only one).
PURPOSE = "shopify-credentials"
# Tests replace this with an httpx client on a fake store.
HTTP: httpx.AsyncClient | None = None


class StoreConnectionError(DomainError):
    status_code = 400
    code = "store_connection_failed"


class ShopifyConnectionError(StoreConnectionError):
    code = "shopify_connection_failed"  # unchanged for Shopify stores


def connection_error(platform: Platform, message: str) -> StoreConnectionError:
    cls = ShopifyConnectionError if platform == Platform.SHOPIFY else StoreConnectionError
    return cls(message)


def label(store: SalesChannel | None) -> str:
    return LABELS.get(store.platform, "the store") if store is not None else "the store"


@dataclass(frozen=True)
class ShipFrom:
    name: str
    line1: str
    city: str
    region: str
    postal_code: str
    country: str
    phone: str = ""


@dataclass(frozen=True)
class SyncResult:
    imported: int
    updated: int
    closed: int


def client_for(store: SalesChannel) -> ChannelClient:
    creds = unseal_json(store.credentials_enc, PURPOSE)
    return make_client(Platform(store.platform), store.address, creds, HTTP)


# ---------------------------------------------------------------- stores


async def list_stores(session: AsyncSession, tenant_id: uuid.UUID) -> list[SalesChannel]:
    return list(
        await session.scalars(
            select(SalesChannel)
            .where(SalesChannel.tenant_id == tenant_id, SalesChannel.is_active.is_(True))
            .order_by(SalesChannel.created_at)
        )
    )


async def get_store(
    session: AsyncSession, tenant_id: uuid.UUID, store_id: uuid.UUID
) -> SalesChannel:
    store = await session.scalar(
        select(SalesChannel).where(SalesChannel.tenant_id == tenant_id, SalesChannel.id == store_id)
    )
    if store is None or not store.is_active:
        raise NotFound("Store not found")
    return store


async def connect_store(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    *,
    platform: Platform = Platform.SHOPIFY,
    address: str,
    credentials: dict[str, str],
    customer_id: uuid.UUID,
    ship_from: ShipFrom,
    notify_customer: bool,
) -> SalesChannel:
    if not await customer_exists(session, tenant_id, customer_id):
        raise NotFound("Customer not found")
    existing = await session.scalar(
        select(SalesChannel).where(
            SalesChannel.tenant_id == tenant_id,
            SalesChannel.address == address,
            SalesChannel.is_active.is_(True),
        )
    )
    if existing is not None:
        raise Conflict(f"{address} is already connected")
    missing = [k for k in CREDENTIALS[platform] if not (credentials.get(k) or "").strip()]
    if missing:
        raise DomainError(f"{LABELS[platform]} needs: {', '.join(missing)}")
    creds = {k: credentials[k].strip() for k in CREDENTIALS[platform]}
    try:
        # Only keep keys that work.
        name = await make_client(platform, address, creds, HTTP).verify()
    except ChannelError as exc:
        raise connection_error(platform, exc.message) from exc
    store = SalesChannel(
        tenant_id=tenant_id,
        platform=platform,
        address=address,
        name=name[:120],
        credentials_enc=seal_json(creds, PURPOSE),
        customer_id=customer_id,
        origin_name=ship_from.name.strip(),
        origin_line1=ship_from.line1.strip(),
        origin_city=ship_from.city.strip(),
        origin_region=ship_from.region.strip(),
        origin_postal_code=ship_from.postal_code.strip(),
        origin_country=ship_from.country.upper(),
        origin_phone=ship_from.phone.strip(),
        notify_customer=notify_customer,
    )
    session.add(store)
    await session.flush()
    record_event(
        session,
        tenant_id,
        "sales_channel.connected",
        str(store.id),
        {"platform": platform.value, "address": address, "name": store.name},
    )
    await session.commit()
    return store


async def disconnect_store(
    session: AsyncSession, tenant_id: uuid.UUID, store_id: uuid.UUID
) -> None:
    store = await get_store(session, tenant_id, store_id)
    store.is_active = False  # orders keep pointing at it
    record_event(
        session,
        tenant_id,
        "sales_channel.disconnected",
        str(store.id),
        {"platform": store.platform, "name": store.name},
    )
    await session.commit()


async def open_order_counts(session: AsyncSession, tenant_id: uuid.UUID) -> dict[uuid.UUID, int]:
    rows = await session.execute(
        select(ChannelOrder.store_id, func.count())
        .where(ChannelOrder.tenant_id == tenant_id, ChannelOrder.status == OrderStatus.OPEN)
        .group_by(ChannelOrder.store_id)
    )
    return {store_id: int(n) for store_id, n in rows.all()}


# ---------------------------------------------------------------- import


def _apply(order: ChannelOrder, src: RemoteOrder) -> None:
    a = src.address
    order.number = src.number[:40]
    order.placed_at = src.placed_at
    order.email = src.email[:254]
    order.ship_name = a["name"][:160]
    order.ship_company = a["company"][:160]
    order.ship_line1 = a["line1"][:160]
    order.ship_line2 = a["line2"][:160]
    order.ship_city = a["city"][:120]
    order.ship_region = a["region"][:40]
    order.ship_postal_code = a["postal_code"][:20]
    order.ship_country = a["country"][:2]
    order.ship_phone = a["phone"][:30]
    order.total_amount = src.total_amount
    order.currency = src.currency[:3]
    order.weight_lb = src.weight_lb
    order.items = [
        {
            "title": line.title[:200],
            "sku": line.sku[:35],
            "quantity": line.quantity,
            "unit_price": str(line.unit_price),
            "weight_lb": str(line.weight_lb),
            "hs_code": line.hs_code[:10],
            "origin_country": line.origin_country[:2],
        }
        for line in src.lines
    ]


async def sync_store(
    session: AsyncSession, tenant_id: uuid.UUID, store: SalesChannel
) -> SyncResult:
    """Imports orders waiting to ship. Orders not yet shipped from Lanewise that are no longer
    open in the store (fulfilled or cancelled there) are closed."""
    try:
        remote, complete = await client_for(store).open_orders()
    except ChannelError as exc:
        store.last_error = exc.message[:500]
        await session.commit()
        raise connection_error(Platform(store.platform), exc.message) from exc

    existing = {
        o.external_id: o
        for o in await session.scalars(
            select(ChannelOrder).where(
                ChannelOrder.tenant_id == tenant_id, ChannelOrder.store_id == store.id
            )
        )
    }
    imported = updated = closed = 0
    seen: set[str] = set()
    for src in remote:
        if src.cancelled or src.fulfilled or not src.lines:
            continue
        seen.add(src.id)
        order = existing.get(src.id)
        if order is None:
            order = ChannelOrder(tenant_id=tenant_id, store_id=store.id, external_id=src.id)
            _apply(order, src)
            session.add(order)
            imported += 1
        elif order.status == OrderStatus.OPEN and order.shipment_id is None:
            _apply(order, src)  # address or items changed in the store
            updated += 1
        elif order.status == OrderStatus.CLOSED:
            order.status = OrderStatus.OPEN  # reopened in the store
            _apply(order, src)
            updated += 1
    if complete:
        for order in existing.values():
            if (
                order.external_id not in seen
                and order.status == OrderStatus.OPEN
                and order.shipment_id is None
            ):
                order.status = OrderStatus.CLOSED
                closed += 1
    store.last_synced_at = utcnow()
    store.last_error = ""
    if imported:
        record_event(session, tenant_id, "orders.imported", str(store.id), {"count": imported})
    await session.commit()
    return SyncResult(imported=imported, updated=updated, closed=closed)


# ---------------------------------------------------------------- orders


async def get_order(
    session: AsyncSession, tenant_id: uuid.UUID, order_id: uuid.UUID
) -> ChannelOrder:
    order = await session.scalar(
        select(ChannelOrder).where(ChannelOrder.tenant_id == tenant_id, ChannelOrder.id == order_id)
    )
    if order is None:
        raise NotFound("Order not found")
    return order


async def list_orders(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    status: OrderStatus | None,
    q: str | None,
    limit: int,
    offset: int,
) -> tuple[list[ChannelOrder], int, dict[str, int]]:
    base = select(ChannelOrder).where(ChannelOrder.tenant_id == tenant_id)
    stmt = base.where(ChannelOrder.status == status) if status else base
    if q:
        like = f"%{q.lower()}%"
        stmt = stmt.where(
            func.lower(ChannelOrder.number).like(like)
            | func.lower(ChannelOrder.ship_name).like(like)
            | func.lower(ChannelOrder.ship_city).like(like)
            | func.lower(ChannelOrder.email).like(like)
        )
    total = await session.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = await session.scalars(
        stmt.order_by(ChannelOrder.placed_at.desc()).limit(limit).offset(offset)
    )
    counts = dict(
        (
            await session.execute(
                select(ChannelOrder.status, func.count())
                .where(ChannelOrder.tenant_id == tenant_id)
                .group_by(ChannelOrder.status)
            )
        ).all()
    )
    return (
        list(rows),
        int(total or 0),
        {s.value: int(counts.get(s.value, 0)) for s in OrderStatus},
    )


def _commodity(order: ChannelOrder) -> str:
    qty = sum(int(i["quantity"]) for i in order.items)
    names = ", ".join(dict.fromkeys(i["title"] for i in order.items))
    return f"{qty} item{'s' if qty != 1 else ''}: {names}"[:120]


def _customs_for_order(order: ChannelOrder, store: SalesChannel) -> CustomsIn | None:
    """A declaration from the order's lines, or None if the store lacks something it needs
    (the shipment page then asks for it)."""
    weight_each = order.weight_lb / max(sum(int(i["quantity"]) for i in order.items), 1)
    try:
        return CustomsIn(
            contents_type="merchandise",
            incoterm="DAP",
            currency=order.currency,
            invoice_number=order.number.lstrip("#")[:35],
            items=[
                CustomsItemIn(
                    description=i["title"][:105],
                    quantity=int(i["quantity"]),
                    unit_value=Decimal(i["unit_price"]).quantize(Decimal("0.01")),
                    weight_lb=(Decimal(i["weight_lb"]) or weight_each or Decimal("0.1")),
                    origin_country=i["origin_country"] or store.origin_country,
                    hs_code=i["hs_code"],
                    sku=i["sku"],
                )
                for i in order.items
            ],
        )
    except (ValidationError, ArithmeticError):
        return None


async def create_shipment(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    order: ChannelOrder,
    *,
    weight_lb: int | None = None,
    length_in: Decimal | None = None,
    width_in: Decimal | None = None,
    height_in: Decimal | None = None,
) -> Shipment:
    if order.shipment_id is not None:
        raise Conflict("This order already has a shipment")
    if order.status != OrderStatus.OPEN:
        raise DomainError(f"This order is {order.status} and can't be shipped from Lanewise")
    store = await session.get(SalesChannel, order.store_id)
    if store is None or not store.is_active:
        raise DomainError(f"Reconnect the {label(store)} store to ship its orders")
    if not (order.ship_line1 and order.ship_city and order.ship_country):
        raise DomainError(f"The order has no complete shipping address in {label(store)}")

    now = utcnow().replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    weight = weight_lb or max(math.ceil(order.weight_lb), 1)
    contact = order.ship_name or order.ship_company
    data = ShipmentCreate(
        customer_id=store.customer_id,
        customer_reference=f"{label(store)} {order.number}"[:80],
        pickup=StopIn(
            name=store.origin_name,
            line1=store.origin_line1,
            city=store.origin_city,
            region=store.origin_region,
            postal_code=store.origin_postal_code,
            country=store.origin_country,
            phone=store.origin_phone,
            window_start=now,
            window_end=now + timedelta(hours=4),
        ),
        delivery=StopIn(
            name=(order.ship_company or order.ship_name)[:160],
            contact=contact[:120] if order.ship_company else "",
            line1=", ".join(p for p in (order.ship_line1, order.ship_line2) if p)[:160],
            city=order.ship_city,
            region=order.ship_region,
            postal_code=order.ship_postal_code,
            country=order.ship_country,
            phone=order.ship_phone,
            window_start=now + timedelta(days=1),
            window_end=now + timedelta(days=7),
        ),
        weight_lb=weight,
        length_in=length_in,
        width_in=width_in,
        height_in=height_in,
        commodity=_commodity(order),
        special_instructions=(
            ""
            if order.weight_lb > 0 or weight_lb
            else f"{label(store)} has no weight for these products: check the weight before "
            "buying a label."
        ),
        book=False,  # a draft until the label is bought
    )
    shipment = await shipments.create_shipment(session, tenant_id, data)
    order.shipment_id = shipment.id
    await session.commit()
    if customs_service.required_for(shipment):
        declaration = _customs_for_order(order, store)
        if declaration is not None:
            await customs_service.save_declaration(session, tenant_id, shipment, declaration)
    return shipment


async def order_for_shipment(
    session: AsyncSession, tenant_id: uuid.UUID, shipment_id: uuid.UUID
) -> ChannelOrder | None:
    return await session.scalar(
        select(ChannelOrder).where(
            ChannelOrder.tenant_id == tenant_id, ChannelOrder.shipment_id == shipment_id
        )
    )


async def push_fulfillment(
    session: AsyncSession, tenant_id: uuid.UUID, order: ChannelOrder, shipment: Shipment
) -> ChannelOrder:
    """Sends the tracking number to the store. Failures are kept on the order (and retried by
    the worker), never raised: the label is bought either way."""
    store = await session.get(SalesChannel, order.store_id)
    order.status = OrderStatus.SHIPPED
    order.updated_at = utcnow()  # the worker retries failures some minutes after this
    if store is None or not store.is_active:
        order.fulfillment_status = FulfillmentStatus.FAILED
        order.fulfillment_error = f"The {label(store)} store is disconnected"
    else:
        try:
            order.fulfillment_id = await client_for(store).fulfill(
                order.external_id, shipment.carrier, shipment.tracking_number, store.notify_customer
            )
            order.fulfillment_status = FulfillmentStatus.SENT
            order.fulfillment_error = ""
            order.fulfilled_at = utcnow()
            record_event(
                session,
                tenant_id,
                "order.fulfilled",
                str(order.id),
                {"number": order.number, "tracking_number": shipment.tracking_number},
            )
        except ChannelError as exc:
            log.warning("store fulfillment failed for %s: %s", order.number, exc.message)
            order.fulfillment_status = FulfillmentStatus.FAILED
            order.fulfillment_error = exc.message[:500]
    await session.commit()
    return order


async def label_bought(session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment) -> None:
    order = await order_for_shipment(session, tenant_id, shipment.id)
    if order is not None and order.fulfillment_status != FulfillmentStatus.SENT:
        await push_fulfillment(session, tenant_id, order, shipment)


async def label_voided(session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment) -> None:
    """The order is open again; what was sent to the store (if anything) is taken back."""
    order = await order_for_shipment(session, tenant_id, shipment.id)
    if order is None:
        return
    if order.fulfillment_status == FulfillmentStatus.SENT and order.fulfillment_id:
        store = await session.get(SalesChannel, order.store_id)
        try:
            if store is None or not store.is_active:
                raise ChannelError(f"The {label(store)} store is disconnected")
            await client_for(store).cancel_fulfillment(order.external_id, order.fulfillment_id)
        except ChannelError as exc:
            log.warning("store fulfillment cancel failed for %s: %s", order.number, exc.message)
            order.fulfillment_error = (
                f"The label was voided but {label(store)} still shows it shipped: {exc.message}"
            )[:500]
            order.status = OrderStatus.OPEN
            order.fulfillment_status = FulfillmentStatus.NONE
            await session.commit()
            return
    order.status = OrderStatus.OPEN
    order.fulfillment_id = ""
    order.fulfillment_status = FulfillmentStatus.NONE
    order.fulfillment_error = ""
    order.fulfilled_at = None
    await session.commit()


async def retry_fulfillment(
    session: AsyncSession, tenant_id: uuid.UUID, order: ChannelOrder
) -> ChannelOrder:
    if order.fulfillment_status != FulfillmentStatus.FAILED or order.shipment_id is None:
        raise DomainError("Only a failed tracking update can be retried")
    shipment = await shipments.get_shipment(session, tenant_id, order.shipment_id)
    if not shipment.tracking_number or shipment.label_voided_at:
        raise DomainError("The shipment has no active label")
    return await push_fulfillment(session, tenant_id, order, shipment)


# ---------------------------------------------------------------- worker


async def sync_due_stores(session: AsyncSession, every_minutes: int) -> int:
    """Worker: syncs stores not synced for `every_minutes`, and retries failed tracking
    updates. Returns the number of orders imported."""
    due = utcnow() - timedelta(minutes=every_minutes)
    imported = 0
    for store in await session.scalars(
        select(SalesChannel).where(
            SalesChannel.is_active.is_(True),
            (SalesChannel.last_synced_at.is_(None)) | (SalesChannel.last_synced_at < due),
        )
    ):
        try:
            imported += (await sync_store(session, store.tenant_id, store)).imported
        except StoreConnectionError:
            store.last_synced_at = utcnow()  # error kept on the store; try next round
            await session.commit()
    failed = await session.scalars(
        select(ChannelOrder)
        .where(
            ChannelOrder.fulfillment_status == FulfillmentStatus.FAILED,
            ChannelOrder.updated_at < due,
        )
        .limit(20)
    )
    for order in list(failed):
        try:
            await retry_fulfillment(session, order.tenant_id, order)
        except DomainError:
            continue
    return imported
