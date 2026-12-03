import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.crm.queries import customer_names
from app.modules.identity.models import ADMIN_ROLES, OPERATOR_ROLES
from app.modules.orders import service
from app.modules.orders.channels import CREDENTIALS, LABELS, normalize_address
from app.modules.orders.models import ChannelOrder, OrderStatus, Platform, SalesChannel
from app.modules.orders.shopify import SCOPES, normalize_domain
from app.modules.shipments.models import Shipment

admin_only = require_role(ADMIN_ROLES)
operators_only = require_role(OPERATOR_ROLES)
# Shopify only, from before other platforms: kept unchanged, deprecated for /v1/sales-channels.
stores_router = APIRouter(prefix="/v1/shopify-stores", tags=["orders"])
channels_router = APIRouter(prefix="/v1/sales-channels", tags=["orders"])
orders_router = APIRouter(prefix="/v1/orders", tags=["orders"])


class ShipFromIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    line1: str = Field(min_length=1, max_length=160)
    city: str = Field(min_length=1, max_length=120)
    region: str = Field(default="", max_length=40)
    postal_code: str = Field(min_length=1, max_length=20)
    country: str = Field(default="US", min_length=2, max_length=2)
    phone: str = Field(default="", max_length=30)


class ShopifyStoreIn(BaseModel):
    shop_domain: str = Field(min_length=1, max_length=200, description="my-store.myshopify.com")
    client_id: str = Field(min_length=1, max_length=200)
    client_secret: str = Field(min_length=1, max_length=200)
    customer_id: uuid.UUID = Field(description="The customer this store's shipments belong to")
    ship_from: ShipFromIn
    notify_customer: bool = Field(
        default=True, description="Shopify emails the buyer the tracking number"
    )

    @field_validator("shop_domain")
    @classmethod
    def _domain(cls, v: str) -> str:
        return normalize_domain(v)


class ShopifyStoreOut(BaseModel):
    """Credentials are never returned."""

    id: uuid.UUID
    shop_domain: str
    name: str
    customer_id: uuid.UUID
    customer_name: str
    ship_from: ShipFromIn
    notify_customer: bool
    last_synced_at: datetime | None
    last_error: str
    open_orders: int
    created_at: datetime


class ShopifyStoresOut(BaseModel):
    stores: list[ShopifyStoreOut]
    required_scopes: list[str]


PlatformName = Literal["shopify", "woocommerce", "magento"]


class SalesChannelIn(BaseModel):
    platform: PlatformName
    address: str = Field(
        min_length=1,
        max_length=200,
        description="Shopify: my-store.myshopify.com. WooCommerce and Magento: the store's "
        "https address.",
    )
    credentials: dict[str, str] = Field(
        description="Shopify: client_id, client_secret. WooCommerce: consumer_key, "
        "consumer_secret. Magento: access_token."
    )
    customer_id: uuid.UUID = Field(description="The customer this store's shipments belong to")
    ship_from: ShipFromIn
    notify_customer: bool = Field(
        default=True, description="The store tells the buyer the tracking number"
    )

    @model_validator(mode="after")
    def _check(self) -> "SalesChannelIn":
        self.address = normalize_address(Platform(self.platform), self.address)
        needed = CREDENTIALS[Platform(self.platform)]
        missing = [k for k in needed if not (self.credentials.get(k) or "").strip()]
        if missing:
            raise ValueError(f"{LABELS[Platform(self.platform)]} needs: {', '.join(missing)}")
        self.credentials = {k: self.credentials[k] for k in needed}
        return self


class SalesChannelOut(BaseModel):
    """Credentials are never returned."""

    id: uuid.UUID
    platform: PlatformName
    platform_name: str
    address: str
    name: str
    customer_id: uuid.UUID
    customer_name: str
    ship_from: ShipFromIn
    notify_customer: bool
    last_synced_at: datetime | None
    last_error: str
    open_orders: int
    created_at: datetime
    sync_stock: bool = Field(description="The store is told how many of each product it can sell")
    stock_synced_at: datetime | None
    stock_error: str


class PlatformOut(BaseModel):
    id: PlatformName
    name: str
    credentials: list[str] = Field(description="Keys to send in `credentials` when connecting")


class SalesChannelsOut(BaseModel):
    channels: list[SalesChannelOut]
    platforms: list[PlatformOut]
    shopify_scopes: list[str]


class ChannelSyncOut(BaseModel):
    imported: int
    updated: int
    closed: int
    channel: SalesChannelOut


class SyncOut(BaseModel):
    imported: int
    updated: int
    closed: int
    store: ShopifyStoreOut


class OrderItemOut(BaseModel):
    title: str
    sku: str
    quantity: int
    unit_price: Decimal
    weight_lb: Decimal
    hs_code: str
    origin_country: str


class OrderOut(BaseModel):
    id: uuid.UUID
    store_id: uuid.UUID
    store_name: str
    store_platform: str = Field(description="shopify, woocommerce or magento")
    number: str
    placed_at: datetime
    email: str
    ship_name: str
    ship_company: str
    ship_line1: str
    ship_line2: str
    ship_city: str
    ship_region: str
    ship_postal_code: str
    ship_country: str
    ship_phone: str
    total_amount: Decimal
    currency: str
    weight_lb: Decimal
    items: list[OrderItemOut]
    status: OrderStatus
    shipment_id: uuid.UUID | None
    shipment_number: str
    tracking_number: str
    fulfillment_status: str
    fulfillment_error: str
    fulfilled_at: datetime | None
    stock_short: str = Field(
        default="",
        description="Set when the label was bought for stock that wasn't on the shelves",
    )


class OrderCounts(BaseModel):
    open: int = 0
    shipped: int = 0
    closed: int = 0


class OrderPage(BaseModel):
    items: list[OrderOut]
    total: int
    counts: OrderCounts


class CreateShipmentIn(BaseModel):
    weight_lb: int | None = Field(
        default=None, gt=0, le=10_000, description="Defaults to the weight from the store"
    )
    length_in: Decimal | None = Field(default=None, gt=0, le=200)
    width_in: Decimal | None = Field(default=None, gt=0, le=200)
    height_in: Decimal | None = Field(default=None, gt=0, le=200)


class CreateShipmentOut(BaseModel):
    shipment_id: uuid.UUID
    order: OrderOut


def _ship_from(s: SalesChannel) -> ShipFromIn:
    return ShipFromIn(
        name=s.origin_name,
        line1=s.origin_line1,
        city=s.origin_city,
        region=s.origin_region,
        postal_code=s.origin_postal_code,
        country=s.origin_country,
        phone=s.origin_phone,
    )


async def _channels_out(
    session: AsyncSession, tenant_id: uuid.UUID, stores: list[SalesChannel]
) -> list[SalesChannelOut]:
    names = await customer_names(session, tenant_id, {s.customer_id for s in stores})
    counts = await service.open_order_counts(session, tenant_id)
    return [
        SalesChannelOut(
            id=s.id,
            platform=s.platform,
            platform_name=LABELS[Platform(s.platform)],
            address=s.address,
            name=s.name,
            customer_id=s.customer_id,
            customer_name=names.get(s.customer_id, ""),
            ship_from=_ship_from(s),
            notify_customer=s.notify_customer,
            last_synced_at=s.last_synced_at,
            last_error=s.last_error,
            open_orders=counts.get(s.id, 0),
            created_at=s.created_at,
            sync_stock=s.sync_stock,
            stock_synced_at=s.stock_synced_at,
            stock_error=s.stock_error,
        )
        for s in stores
    ]


async def _stores_out(
    session: AsyncSession, tenant_id: uuid.UUID, stores: list[SalesChannel]
) -> list[ShopifyStoreOut]:
    names = await customer_names(session, tenant_id, {s.customer_id for s in stores})
    counts = await service.open_order_counts(session, tenant_id)
    return [
        ShopifyStoreOut(
            id=s.id,
            shop_domain=s.address,
            name=s.name,
            customer_id=s.customer_id,
            customer_name=names.get(s.customer_id, ""),
            ship_from=ShipFromIn(
                name=s.origin_name,
                line1=s.origin_line1,
                city=s.origin_city,
                region=s.origin_region,
                postal_code=s.origin_postal_code,
                country=s.origin_country,
                phone=s.origin_phone,
            ),
            notify_customer=s.notify_customer,
            last_synced_at=s.last_synced_at,
            last_error=s.last_error,
            open_orders=counts.get(s.id, 0),
            created_at=s.created_at,
        )
        for s in stores
    ]


async def _orders_out(
    session: AsyncSession, tenant_id: uuid.UUID, orders: list[ChannelOrder]
) -> list[OrderOut]:
    store_ids = {o.store_id for o in orders}
    stores = {
        s.id: (s.name, s.platform)
        for s in await session.scalars(select(SalesChannel).where(SalesChannel.id.in_(store_ids)))
    }
    shipment_ids = {o.shipment_id for o in orders if o.shipment_id}
    shipments: dict[uuid.UUID, tuple[str, str]] = {}
    if shipment_ids:
        rows = await session.execute(
            select(
                Shipment.id, Shipment.number, Shipment.tracking_number, Shipment.label_voided_at
            ).where(Shipment.tenant_id == tenant_id, Shipment.id.in_(shipment_ids))
        )
        shipments = {
            row.id: (row.number, "" if row.label_voided_at else row.tracking_number)
            for row in rows.all()
        }
    short: dict[uuid.UUID, str] = {}
    if shipment_ids:
        from app.modules.insights.models import ReportedException
        from app.modules.warehouse.shipping import REPORTER

        for sid, text in (
            await session.execute(
                select(ReportedException.shipment_id, ReportedException.description).where(
                    ReportedException.tenant_id == tenant_id,
                    ReportedException.shipment_id.in_(shipment_ids),
                    ReportedException.type == "shortage",
                    ReportedException.reported_by == REPORTER,
                    ReportedException.status == "open",
                )
            )
        ).all():
            short[sid] = text
    out = []
    for o in orders:
        number, tracking = shipments.get(o.shipment_id, ("", "")) if o.shipment_id else ("", "")
        out.append(
            OrderOut(
                id=o.id,
                store_id=o.store_id,
                store_name=stores.get(o.store_id, ("", ""))[0],
                store_platform=stores.get(o.store_id, ("", ""))[1],
                number=o.number,
                placed_at=o.placed_at,
                email=o.email,
                ship_name=o.ship_name,
                ship_company=o.ship_company,
                ship_line1=o.ship_line1,
                ship_line2=o.ship_line2,
                ship_city=o.ship_city,
                ship_region=o.ship_region,
                ship_postal_code=o.ship_postal_code,
                ship_country=o.ship_country,
                ship_phone=o.ship_phone,
                total_amount=o.total_amount,
                currency=o.currency,
                weight_lb=o.weight_lb,
                items=[OrderItemOut.model_validate(i) for i in o.items],
                status=o.status,
                shipment_id=o.shipment_id,
                shipment_number=number,
                tracking_number=tracking,
                fulfillment_status=o.fulfillment_status,
                fulfillment_error=o.fulfillment_error,
                fulfilled_at=o.fulfilled_at,
                stock_short=short.get(o.shipment_id, "") if o.shipment_id else "",
            )
        )
    return out


# ---------------------------------------------------------------- stores


@stores_router.get("", response_model=ShopifyStoresOut)
async def list_stores(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    stores = [
        s
        for s in await service.list_stores(session, tenant.tenant_id)
        if s.platform == Platform.SHOPIFY
    ]
    return ShopifyStoresOut(
        stores=await _stores_out(session, tenant.tenant_id, stores), required_scopes=list(SCOPES)
    )


@stores_router.post("", response_model=ShopifyStoreOut, status_code=status.HTTP_201_CREATED)
async def connect_store(
    body: ShopifyStoreIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Connect a Shopify store. The keys are checked with Shopify first and saved (encrypted)
    only if they work; the store's open orders are imported right away."""
    store = await service.connect_store(
        session,
        tenant.tenant_id,
        platform=Platform.SHOPIFY,
        address=body.shop_domain,
        credentials={"client_id": body.client_id, "client_secret": body.client_secret},
        customer_id=body.customer_id,
        ship_from=service.ShipFrom(**body.ship_from.model_dump()),
        notify_customer=body.notify_customer,
    )
    try:
        await service.sync_store(session, tenant.tenant_id, store)
    except service.StoreConnectionError:
        pass  # kept in last_error; the store is connected
    return (await _stores_out(session, tenant.tenant_id, [store]))[0]


@stores_router.post("/{store_id}/sync", response_model=SyncOut)
async def sync_store(
    store_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    store = await service.get_store(session, tenant.tenant_id, store_id)
    result = await service.sync_store(session, tenant.tenant_id, store)
    return SyncOut(
        imported=result.imported,
        updated=result.updated,
        closed=result.closed,
        store=(await _stores_out(session, tenant.tenant_id, [store]))[0],
    )


@stores_router.delete("/{store_id}", status_code=status.HTTP_204_NO_CONTENT)
async def disconnect_store(
    store_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    await service.disconnect_store(session, tenant.tenant_id, store_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------- sales channels (all platforms)


@channels_router.get("", response_model=SalesChannelsOut)
async def list_channels(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Connected stores on every platform, and what each platform needs to connect."""
    stores = await service.list_stores(session, tenant.tenant_id)
    return SalesChannelsOut(
        channels=await _channels_out(session, tenant.tenant_id, stores),
        platforms=[
            PlatformOut(id=p.value, name=LABELS[p], credentials=list(CREDENTIALS[p]))
            for p in Platform
        ],
        shopify_scopes=list(SCOPES),
    )


@channels_router.post("", response_model=SalesChannelOut, status_code=status.HTTP_201_CREATED)
async def connect_channel(
    body: SalesChannelIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Connect a store. The keys are checked with the store first and saved (encrypted) only if
    they work; its orders waiting to ship are imported right away."""
    store = await service.connect_store(
        session,
        tenant.tenant_id,
        platform=Platform(body.platform),
        address=body.address,
        credentials=body.credentials,
        customer_id=body.customer_id,
        ship_from=service.ShipFrom(**body.ship_from.model_dump()),
        notify_customer=body.notify_customer,
    )
    try:
        await service.sync_store(session, tenant.tenant_id, store)
    except service.StoreConnectionError:
        pass  # kept in last_error; the store is connected
    return (await _channels_out(session, tenant.tenant_id, [store]))[0]


@channels_router.post("/{channel_id}/sync", response_model=ChannelSyncOut)
async def sync_channel(
    channel_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    store = await service.get_store(session, tenant.tenant_id, channel_id)
    result = await service.sync_store(session, tenant.tenant_id, store)
    return ChannelSyncOut(
        imported=result.imported,
        updated=result.updated,
        closed=result.closed,
        channel=(await _channels_out(session, tenant.tenant_id, [store]))[0],
    )


@channels_router.delete("/{channel_id}", status_code=status.HTTP_204_NO_CONTENT)
async def disconnect_channel(
    channel_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    await service.disconnect_store(session, tenant.tenant_id, channel_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------- orders


@orders_router.get("", response_model=OrderPage)
async def list_orders(
    status_filter: OrderStatus | None = Query(default=None, alias="status"),
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    rows, total, counts = await service.list_orders(
        session, tenant.tenant_id, status_filter, q, limit, offset
    )
    return OrderPage(
        items=await _orders_out(session, tenant.tenant_id, rows),
        total=total,
        counts=OrderCounts(**counts),
    )


@orders_router.post(
    "/{order_id}/shipment", response_model=CreateShipmentOut, status_code=status.HTTP_201_CREATED
)
async def create_shipment(
    order_id: uuid.UUID,
    body: CreateShipmentIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """A draft shipment from the order (ship-from: the store's address). International orders
    get a customs declaration from the order's lines when the store has what it needs."""
    order = await service.get_order(session, tenant.tenant_id, order_id)
    shipment = await service.create_shipment(session, tenant.tenant_id, order, **body.model_dump())
    order = await service.get_order(session, tenant.tenant_id, order_id)
    return CreateShipmentOut(
        shipment_id=shipment.id, order=(await _orders_out(session, tenant.tenant_id, [order]))[0]
    )


@orders_router.post("/{order_id}/fulfillment/retry", response_model=OrderOut)
async def retry_fulfillment(
    order_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    order = await service.get_order(session, tenant.tenant_id, order_id)
    order = await service.retry_fulfillment(session, tenant.tenant_id, order)
    return (await _orders_out(session, tenant.tenant_id, [order]))[0]
