"""Warehouse API: warehouses and bins, products and stock, receiving and moves, pick lists,
cycle counts, and stock sync to stores. Reading is open to every member; changing stock needs
an operator role; creating and setting up warehouses needs an admin."""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import DomainError
from app.core.files import CSV, XLSX, file_route
from app.core.outbox import record_event
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.crm.queries import customer_names
from app.modules.identity.models import ADMIN_ROLES, OPERATOR_ROLES
from app.modules.orders import service as orders
from app.modules.orders.models import ChannelOrder, SalesChannel
from app.modules.orders.shopify import STOCK_SCOPES
from app.modules.warehouse import counts, export, importer, picking, sync
from app.modules.warehouse import service as svc
from app.modules.warehouse.models import (
    Bin,
    ChannelStock,
    CountStatus,
    CycleCount,
    Movement,
    MovementKind,
    PickList,
    PickStatus,
    Product,
    Warehouse,
)

admin_only = require_role(ADMIN_ROLES)
operators_only = require_role(OPERATOR_ROLES)

warehouses_router = APIRouter(prefix="/v1/warehouses", tags=["warehouse"])
products_router = APIRouter(prefix="/v1/products", tags=["warehouse"])
inventory_router = APIRouter(prefix="/v1/inventory", tags=["warehouse"])
picks_router = APIRouter(prefix="/v1/pick-lists", tags=["warehouse"])
counts_router = APIRouter(prefix="/v1/cycle-counts", tags=["warehouse"])
channel_stock_router = APIRouter(prefix="/v1/sales-channels", tags=["orders"])

Qty = Field(ge=1, le=1_000_000)


# ---------------------------------------------------------------- warehouses and bins


class WarehouseIn(BaseModel):
    location_id: uuid.UUID = Field(description="A company location (Settings › Organization)")
    code: str = Field(min_length=1, max_length=12, pattern=r"^[A-Za-z0-9-]+$")
    count_every_days: int = Field(default=90, ge=0, le=730, description="0: no count schedule")


class WarehousePatch(BaseModel):
    count_every_days: int | None = Field(default=None, ge=0, le=730)


class WarehouseOut(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    location_id: uuid.UUID
    address: str
    count_every_days: int
    bins: int
    bins_due: int = Field(description="Bins due for a cycle count")


class BinsIn(BaseModel):
    codes: list[str] = Field(default_factory=list, max_length=500)
    prefix: str = Field(default="", max_length=24, description="With start/end: A-01- -> A-01-01..")
    start: int | None = Field(default=None, ge=0, le=99_999)
    end: int | None = Field(default=None, ge=0, le=99_999)
    zone: str = Field(default="", max_length=40)

    @model_validator(mode="after")
    def _one(self) -> "BinsIn":
        if not self.codes and (self.start is None or self.end is None):
            raise ValueError("Give bin codes, or a prefix with a start and end number")
        return self


class BinOut(BaseModel):
    id: uuid.UUID
    code: str
    zone: str
    last_counted_at: datetime | None


async def _warehouses_out(session: AsyncSession, t: uuid.UUID) -> list[WarehouseOut]:
    out = []
    for w, loc in await svc.list_warehouses(session, t):
        n = await session.scalar(
            select(func.count())
            .select_from(Bin)
            .where(Bin.warehouse_id == w.id, Bin.is_active.is_(True))
        )
        out.append(
            WarehouseOut(
                id=w.id,
                code=w.code,
                name=loc.name,
                location_id=loc.id,
                address=", ".join(
                    x for x in (loc.line1, loc.city, loc.region, loc.postal_code) if x
                ),
                count_every_days=w.count_every_days,
                bins=int(n or 0),
                bins_due=len(await counts.due_bins(session, t, w)) if w.count_every_days else 0,
            )
        )
    return out


@warehouses_router.get("", response_model=list[WarehouseOut])
async def list_warehouses(
    tenant: TenantContext = Depends(get_tenant), session: AsyncSession = Depends(get_tenant_session)
):
    return await _warehouses_out(session, tenant.tenant_id)


@warehouses_router.post("", response_model=WarehouseOut, status_code=201)
async def create_warehouse(
    body: WarehouseIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    w = await svc.create_warehouse(
        session, tenant.tenant_id, body.location_id, body.code, body.count_every_days
    )
    return next(o for o in await _warehouses_out(session, tenant.tenant_id) if o.id == w.id)


@warehouses_router.patch("/{warehouse_id}", response_model=WarehouseOut)
async def update_warehouse(
    warehouse_id: uuid.UUID,
    body: WarehousePatch,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    w = await svc.get_warehouse(session, tenant.tenant_id, warehouse_id)
    if body.count_every_days is not None:
        w.count_every_days = body.count_every_days
    await session.commit()
    return next(o for o in await _warehouses_out(session, tenant.tenant_id) if o.id == w.id)


@warehouses_router.get("/{warehouse_id}/bins", response_model=list[BinOut])
async def list_bins(
    warehouse_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    await svc.get_warehouse(session, tenant.tenant_id, warehouse_id)
    return [
        BinOut(id=b.id, code=b.code, zone=b.zone, last_counted_at=b.last_counted_at)
        for b in await svc.list_bins(session, tenant.tenant_id, warehouse_id)
    ]


@warehouses_router.post("/{warehouse_id}/bins", response_model=list[BinOut], status_code=201)
async def add_bins(
    warehouse_id: uuid.UUID,
    body: BinsIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Add bins by code, or a numbered range (prefix A-01-, 1 to 20 -> A-01-01 ... A-01-20)."""
    codes = list(body.codes)
    if body.start is not None and body.end is not None:
        codes += svc.bin_range(body.prefix, body.start, body.end)
    made = await svc.add_bins(session, tenant.tenant_id, warehouse_id, codes, body.zone)
    return [BinOut(id=b.id, code=b.code, zone=b.zone, last_counted_at=None) for b in made]


# ---------------------------------------------------------------- products and stock


class ProductIn(BaseModel):
    customer_id: uuid.UUID = Field(description="Whose product this is (3PL: each customer's own)")
    sku: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=200)
    barcode: str = Field(default="", max_length=64)
    weight_lb: Decimal = Field(default=Decimal(0), ge=0, le=10_000)
    length_in: Decimal = Field(default=Decimal(0), ge=0, le=1_000)
    width_in: Decimal = Field(default=Decimal(0), ge=0, le=1_000)
    height_in: Decimal = Field(default=Decimal(0), ge=0, le=1_000)
    unit_value: Decimal = Field(default=Decimal(0), ge=0, le=1_000_000)
    hs_code: str = Field(default="", max_length=10, pattern=r"^[0-9.]*$")
    origin_country: str = Field(default="", max_length=2, pattern=r"^([A-Za-z]{2})?$")
    low_stock_at: int = Field(default=0, ge=0, le=1_000_000)


class ProductPatch(BaseModel):
    sku: str | None = Field(default=None, min_length=1, max_length=64)
    name: str | None = Field(default=None, min_length=1, max_length=200)
    barcode: str | None = Field(default=None, max_length=64)
    weight_lb: Decimal | None = Field(default=None, ge=0, le=10_000)
    length_in: Decimal | None = Field(default=None, ge=0, le=1_000)
    width_in: Decimal | None = Field(default=None, ge=0, le=1_000)
    height_in: Decimal | None = Field(default=None, ge=0, le=1_000)
    unit_value: Decimal | None = Field(default=None, ge=0, le=1_000_000)
    hs_code: str | None = Field(default=None, max_length=10, pattern=r"^[0-9.]*$")
    origin_country: str | None = Field(default=None, max_length=2, pattern=r"^([A-Za-z]{2})?$")
    low_stock_at: int | None = Field(default=None, ge=0, le=1_000_000)
    is_active: bool | None = None


class BinStockOut(BaseModel):
    bin_id: uuid.UUID
    bin_code: str
    warehouse_code: str
    quantity: int


class ProductOut(BaseModel):
    id: uuid.UUID
    customer_id: uuid.UUID
    customer_name: str
    sku: str
    name: str
    barcode: str
    weight_lb: Decimal
    length_in: Decimal
    width_in: Decimal
    height_in: Decimal
    unit_value: Decimal
    hs_code: str
    origin_country: str
    low_stock_at: int
    is_active: bool
    on_hand: int
    reserved: int = Field(description="Sold on open store orders, not picked yet")
    available: int = Field(description="On hand minus reserved: what stores may still sell")
    low_stock: bool
    bins: list[BinStockOut]
    is_kit: bool = Field(description="Sold as one SKU, made of `components` (no stock of its own)")
    components: list["KitPartOut"] = Field(description="A kit's parts; empty for other products")


class KitPartOut(BaseModel):
    product_id: uuid.UUID
    sku: str
    name: str
    quantity: int = Field(description="How many go into each kit")
    available: int = Field(description="The part's own free stock")


class KitPartIn(BaseModel):
    product_id: uuid.UUID
    quantity: int = Field(default=1, ge=1, le=1000)


class KitIn(BaseModel):
    components: list[KitPartIn] = Field(
        max_length=50, description="The parts of one kit; an empty list makes it a plain product"
    )


class ProductPage(BaseModel):
    items: list[ProductOut]
    total: int


async def _products_out(
    session: AsyncSession, t: uuid.UUID, products: list[Product]
) -> list[ProductOut]:
    names = await customer_names(session, t, {p.customer_id for p in products})
    levels = await svc.stock_for(session, t, products)
    kit_ids = [p.id for p in products if p.is_kit]
    lines = await svc.kit_lines(session, t, kit_ids) if kit_ids else {}
    part_ids = {c for parts in lines.values() for c, _ in parts}
    parts = (
        {p.id: p for p in await session.scalars(select(Product).where(Product.id.in_(part_ids)))}
        if part_ids
        else {}
    )
    part_stock = await svc.stock_for(session, t, list(parts.values())) if parts else {}
    bin_ids = {b for s in levels.values() for b in s.bins}
    bins = {}
    if bin_ids:
        rows = await session.execute(
            select(Bin.id, Bin.code, Warehouse.code)
            .join(Warehouse, Warehouse.id == Bin.warehouse_id)
            .where(Bin.id.in_(bin_ids))
        )
        bins = {bid: (code, wcode) for bid, code, wcode in rows.all()}
    out = []
    for p in products:
        s = levels[p.id]
        out.append(
            ProductOut(
                id=p.id,
                customer_id=p.customer_id,
                customer_name=names.get(p.customer_id, ""),
                sku=p.sku,
                name=p.name,
                barcode=p.barcode,
                weight_lb=p.weight_lb,
                length_in=p.length_in,
                width_in=p.width_in,
                height_in=p.height_in,
                unit_value=p.unit_value,
                hs_code=p.hs_code,
                origin_country=p.origin_country,
                low_stock_at=p.low_stock_at,
                is_active=p.is_active,
                on_hand=s.on_hand,
                reserved=s.reserved,
                available=s.available,
                low_stock=svc.low_stock(p, s),
                bins=sorted(
                    (
                        BinStockOut(
                            bin_id=b, bin_code=bins[b][0], warehouse_code=bins[b][1], quantity=q
                        )
                        for b, q in s.bins.items()
                        if b in bins
                    ),
                    key=lambda x: (x.warehouse_code, x.bin_code),
                ),
                is_kit=p.is_kit,
                components=[
                    KitPartOut(
                        product_id=cid,
                        sku=parts[cid].sku,
                        name=parts[cid].name,
                        quantity=qty,
                        available=part_stock[cid].available,
                    )
                    for cid, qty in sorted(lines.get(p.id, []), key=lambda x: parts[x[0]].sku)
                    if cid in parts
                ],
            )
        )
    return out


@products_router.get("", response_model=ProductPage)
async def list_products(
    customer_id: uuid.UUID | None = None,
    q: str | None = Query(default=None, max_length=100),
    low_stock: bool = False,
    include_inactive: bool = False,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    t = tenant.tenant_id
    stmt = _product_query(t, customer_id, q, include_inactive)
    if low_stock:  # needs stock numbers: filter after computing them
        everything = await _products_out(session, t, list(await session.scalars(stmt)))
        hits = [p for p in everything if p.low_stock]
        return ProductPage(items=hits[offset : offset + limit], total=len(hits))
    total = await session.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = list(await session.scalars(stmt.limit(limit).offset(offset)))
    return ProductPage(items=await _products_out(session, t, rows), total=int(total or 0))


def _product_query(
    t: uuid.UUID, customer_id: uuid.UUID | None, q: str | None, include_inactive: bool
):
    stmt = select(Product).where(Product.tenant_id == t)
    if not include_inactive:
        stmt = stmt.where(Product.is_active.is_(True))
    if customer_id:
        stmt = stmt.where(Product.customer_id == customer_id)
    if q:
        like = f"%{q.strip().lower()}%"
        stmt = stmt.where(
            func.lower(Product.sku).like(like)
            | func.lower(Product.name).like(like)
            | (Product.barcode == q.strip())
        )
    return stmt.order_by(Product.sku)


@products_router.get("/export", **file_route(CSV, XLSX))
async def export_products(
    format: Literal["csv", "xlsx"] = "csv",
    customer_id: uuid.UUID | None = None,
    q: str | None = Query(default=None, max_length=100),
    low_stock: bool = False,
    include_inactive: bool = False,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Products with the same filters as the list, as CSV or Excel. The editable columns use
    the product import's names, so the file can be edited and imported again; the stock columns
    are read-only (the import skips them)."""
    t = tenant.tenant_id
    products = await _products_out(
        session, t, list(await session.scalars(_product_query(t, customer_id, q, include_inactive)))
    )
    if low_stock:
        products = [p for p in products if p.low_stock]
    table = export.rows(products)
    record_event(session, t, "products.exported", "products", {"rows": len(table)})
    await session.commit()
    if format == "xlsx":
        return Response(
            export.to_xlsx(table),
            media_type=XLSX,
            headers={"Content-Disposition": 'attachment; filename="lanewise-products.xlsx"'},
        )
    return Response(
        export.to_csv(table),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="lanewise-products.csv"'},
    )


@products_router.post("", response_model=ProductOut, status_code=201)
async def create_product(
    body: ProductIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    data = body.model_dump()
    data["origin_country"] = data["origin_country"].upper()
    p = await svc.create_product(session, tenant.tenant_id, **data)
    return (await _products_out(session, tenant.tenant_id, [p]))[0]


@products_router.post("/import/preview", response_model=importer.ProductImportPreviewOut)
async def preview_product_import(
    body: importer.ProductImportPreviewIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Columns with a suggested field each, and how many rows are new products, updates, or
    need a fix; and how much opening stock would be received."""
    return await importer.preview(session, tenant.tenant_id, body)


@products_router.get("/imports", response_model=list[importer.ProductImportSummary])
async def list_imports(
    limit: int = Query(default=10, ge=1, le=50),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Recent product imports, newest first, with whether each can still be undone."""
    return await importer.recent_imports(session, tenant.tenant_id, limit)


@products_router.post("/imports/{import_id}/undo", response_model=importer.ProductImportUndoOut)
async def undo_import(
    import_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Reverses an import, all or nothing: its stock movements (as adjustments), the product
    details it changed, and the products it created (retired). Refused once any of its
    products has had stock moves or edits since, or one it created has become part of a kit."""
    return await importer.undo_import(session, tenant.tenant_id, import_id)


@products_router.post("/import", response_model=importer.ProductImportOut)
async def import_products(
    body: importer.ProductImportIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Creates new products and updates existing ones (same customer and SKU) with the filled-in
    columns. Quantities are opening stock: received into the bin only for products with no stock
    yet, so importing the same file twice never doubles stock."""
    return await importer.run_import(session, tenant.tenant_id, body)


@products_router.get("/lookup", response_model=list[ProductOut])
async def lookup(
    code: str = Query(min_length=1, max_length=64, description="A scanned barcode or a SKU"),
    customer_id: uuid.UUID | None = None,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    found = await svc.find_by_scan(session, tenant.tenant_id, code, customer_id)
    return await _products_out(session, tenant.tenant_id, found)


@products_router.get("/{product_id}", response_model=ProductOut)
async def get_product(
    product_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    p = await svc.get_product(session, tenant.tenant_id, product_id)
    return (await _products_out(session, tenant.tenant_id, [p]))[0]


@products_router.patch("/{product_id}", response_model=ProductOut)
async def update_product(
    product_id: uuid.UUID,
    body: ProductPatch,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    p = await svc.get_product(session, tenant.tenant_id, product_id)
    changes = body.model_dump(exclude_none=True)
    if "origin_country" in changes:
        changes["origin_country"] = changes["origin_country"].upper()
    await svc.update_product(session, tenant.tenant_id, p, **changes)
    return (await _products_out(session, tenant.tenant_id, [p]))[0]


@products_router.put("/{product_id}/components", response_model=ProductOut)
async def set_kit_components(
    product_id: uuid.UUID,
    body: KitIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Makes the product a kit (bundle) of these parts, all the same customer's. A kit has no
    stock of its own: its availability is what the parts' free stock can make, store orders for
    it reserve the parts, and pick lists and labels take the parts off the shelves. An empty
    list makes it a plain product again."""
    p = await svc.get_product(session, tenant.tenant_id, product_id)
    await svc.set_components(
        session, tenant.tenant_id, p, [(c.product_id, c.quantity) for c in body.components]
    )
    return (await _products_out(session, tenant.tenant_id, [p]))[0]


# ---------------------------------------------------------------- receiving and moves


class LineIn(BaseModel):
    product_id: uuid.UUID
    bin_id: uuid.UUID
    quantity: int = Qty


class ReceiveIn(BaseModel):
    lines: list[LineIn] = Field(min_length=1, max_length=500)
    reference: str = Field(default="", max_length=80, description="PO, ASN or carrier reference")


class AdjustIn(BaseModel):
    product_id: uuid.UUID
    bin_id: uuid.UUID
    quantity: int = Field(ge=-1_000_000, le=1_000_000, description="Signed: -2 takes two away")
    reason: str = Field(min_length=1, max_length=200)

    @model_validator(mode="after")
    def _nonzero(self) -> "AdjustIn":
        if self.quantity == 0:
            raise ValueError("quantity can't be 0")
        return self


class TransferIn(BaseModel):
    product_id: uuid.UUID
    from_bin_id: uuid.UUID
    to_bin_id: uuid.UUID
    quantity: int = Qty


class ReceivedOut(BaseModel):
    units: int


class MovementOut(BaseModel):
    id: uuid.UUID
    created_at: datetime
    kind: MovementKind
    product_id: uuid.UUID
    sku: str
    product_name: str
    bin_code: str
    warehouse_code: str
    quantity: int
    balance_after: int
    reason: str
    reference: str
    created_by_name: str


class MovementPage(BaseModel):
    items: list[MovementOut]
    total: int


@inventory_router.post("/receive", response_model=ReceivedOut)
async def receive(
    body: ReceiveIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    units = await svc.receive(
        session,
        tenant.tenant_id,
        [svc.Line(**ln.model_dump()) for ln in body.lines],
        body.reference.strip(),
    )
    return ReceivedOut(units=units)


@inventory_router.post("/adjust", response_model=MovementOut)
async def adjust(
    body: AdjustIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    m = await svc.adjust(
        session,
        tenant.tenant_id,
        svc.Line(body.product_id, body.bin_id, body.quantity),
        body.reason,
    )
    return (await _movements_out(session, [m]))[0]


@inventory_router.post("/transfer", response_model=list[MovementOut])
async def transfer(
    body: TransferIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    await svc.transfer(
        session, tenant.tenant_id, body.product_id, body.from_bin_id, body.to_bin_id, body.quantity
    )
    rows = await session.scalars(
        select(Movement)
        .where(Movement.tenant_id == tenant.tenant_id, Movement.product_id == body.product_id)
        .order_by(Movement.created_at.desc())
        .limit(2)
    )
    return await _movements_out(session, list(rows))


async def _movements_out(session: AsyncSession, rows: list[Movement]) -> list[MovementOut]:
    if not rows:
        return []
    products = {
        p.id: p
        for p in await session.scalars(
            select(Product).where(Product.id.in_({m.product_id for m in rows}))
        )
    }
    bins = {
        bid: (code, wcode)
        for bid, code, wcode in (
            await session.execute(
                select(Bin.id, Bin.code, Warehouse.code)
                .join(Warehouse, Warehouse.id == Bin.warehouse_id)
                .where(Bin.id.in_({m.bin_id for m in rows}))
            )
        ).all()
    }
    return [
        MovementOut(
            id=m.id,
            created_at=m.created_at,
            kind=m.kind,
            product_id=m.product_id,
            sku=products[m.product_id].sku,
            product_name=products[m.product_id].name,
            bin_code=bins.get(m.bin_id, ("", ""))[0],
            warehouse_code=bins.get(m.bin_id, ("", ""))[1],
            quantity=m.quantity,
            balance_after=m.balance_after,
            reason=m.reason,
            reference=m.reference,
            created_by_name=m.created_by_name,
        )
        for m in rows
    ]


@inventory_router.get("/movements", response_model=MovementPage)
async def movements(
    product_id: uuid.UUID | None = None,
    customer_id: uuid.UUID | None = None,
    kind: MovementKind | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """The stock ledger, newest first: every receipt, pick, adjustment, transfer and count."""
    stmt = select(Movement).where(Movement.tenant_id == tenant.tenant_id)
    if product_id:
        stmt = stmt.where(Movement.product_id == product_id)
    if customer_id:
        stmt = stmt.join(Product, Product.id == Movement.product_id).where(
            Product.customer_id == customer_id
        )
    if kind:
        stmt = stmt.where(Movement.kind == kind)
    total = await session.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = list(
        await session.scalars(stmt.order_by(Movement.created_at.desc()).limit(limit).offset(offset))
    )
    return MovementPage(items=await _movements_out(session, rows), total=int(total or 0))


class InventorySummary(BaseModel):
    warehouses: int
    products: int
    units_on_hand: int
    low_stock: int
    open_pick_lists: int
    bins_due: int
    count_accuracy: float | None = Field(description="Share of count lines that matched, 90 days")
    lines_counted: int


@inventory_router.get("/summary", response_model=InventorySummary)
async def summary(
    customer_id: uuid.UUID | None = None,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    t = tenant.tenant_id
    stmt = select(Product).where(Product.tenant_id == t, Product.is_active.is_(True))
    if customer_id:
        stmt = stmt.where(Product.customer_id == customer_id)
    products = list(await session.scalars(stmt))
    levels = await svc.stock_for(session, t, products)
    warehouses = await svc.list_warehouses(session, t)
    due = 0
    for w, _ in warehouses:
        if w.count_every_days:
            due += len(await counts.due_bins(session, t, w))
    open_lists = await session.scalar(
        select(func.count())
        .select_from(PickList)
        .where(
            PickList.tenant_id == t,
            PickList.status.in_([PickStatus.OPEN, PickStatus.PICKING, PickStatus.PICKED]),
        )
    )
    lines, matched = await counts.accuracy(session, t)
    return InventorySummary(
        warehouses=len(warehouses),
        products=len(products),
        units_on_hand=sum(s.on_hand for s in levels.values()),
        low_stock=sum(1 for p in products if svc.low_stock(p, levels[p.id])),
        open_pick_lists=int(open_lists or 0),
        bins_due=due,
        count_accuracy=round(matched / lines, 4) if lines else None,
        lines_counted=lines,
    )


# ---------------------------------------------------------------- pick lists


class PickListIn(BaseModel):
    order_id: uuid.UUID
    warehouse_id: uuid.UUID


class ScanIn(BaseModel):
    code: str = Field(min_length=1, max_length=64, description="Barcode or SKU")
    quantity: int = Field(default=1, ge=1, le=10_000)


class PickedIn(BaseModel):
    picked: int = Field(ge=0, le=1_000_000)


class PackIn(BaseModel):
    weight_lb: int = Field(gt=0, le=10_000, description="The packed box, packaging included")
    length_in: Decimal | None = Field(default=None, gt=0, le=200)
    width_in: Decimal | None = Field(default=None, gt=0, le=200)
    height_in: Decimal | None = Field(default=None, gt=0, le=200)


class PickLineOut(BaseModel):
    id: uuid.UUID
    product_id: uuid.UUID
    sku: str
    name: str
    barcode: str
    bin_id: uuid.UUID
    bin_code: str
    quantity: int
    picked: int


class PickListOut(BaseModel):
    id: uuid.UUID
    number: str
    status: PickStatus
    warehouse_id: uuid.UUID
    warehouse_code: str
    customer_id: uuid.UUID
    customer_name: str
    order_id: uuid.UUID
    order_number: str
    ship_to: str
    created_at: datetime
    picked_at: datetime | None
    picked_by_name: str
    packed_at: datetime | None
    shipment_id: uuid.UUID | None
    units: int
    units_picked: int
    suggested_weight_lb: Decimal = Field(description="Products' weight, before packaging")
    lines: list[PickLineOut]


class ScanOut(BaseModel):
    line_id: uuid.UUID
    sku: str
    bin_code: str
    picked: int
    quantity: int
    done: bool
    pick_list: PickListOut


async def _pick_out(session: AsyncSession, t: uuid.UUID, pl: PickList) -> PickListOut:
    rows = await picking.lines_of(session, pl)
    order = await session.get(ChannelOrder, pl.order_id)
    w = await session.get(Warehouse, pl.warehouse_id)
    names = await customer_names(session, t, {pl.customer_id})
    ship_to = ""
    if order is not None:
        ship_to = ", ".join(
            x
            for x in (order.ship_name or order.ship_company, order.ship_city, order.ship_region)
            if x
        )
    return PickListOut(
        id=pl.id,
        number=pl.number,
        status=pl.status,
        warehouse_id=pl.warehouse_id,
        warehouse_code=w.code if w else "",
        customer_id=pl.customer_id,
        customer_name=names.get(pl.customer_id, ""),
        order_id=pl.order_id,
        order_number=order.number if order else "",
        ship_to=ship_to,
        created_at=pl.created_at,
        picked_at=pl.picked_at,
        picked_by_name=pl.picked_by_name,
        packed_at=pl.packed_at,
        shipment_id=pl.shipment_id,
        units=sum(ln.quantity for ln, _, _ in rows),
        units_picked=sum(ln.picked for ln, _, _ in rows),
        suggested_weight_lb=sum((p.weight_lb * ln.quantity for ln, p, _ in rows), start=Decimal(0)),
        lines=[
            PickLineOut(
                id=ln.id,
                product_id=p.id,
                sku=p.sku,
                name=p.name,
                barcode=p.barcode,
                bin_id=b.id,
                bin_code=b.code,
                quantity=ln.quantity,
                picked=ln.picked,
            )
            for ln, p, b in rows
        ],
    )


@picks_router.get("", response_model=list[PickListOut])
async def list_pick_lists(
    status: Literal["active", "open", "picking", "picked", "packed", "cancelled", "all"] = "active",
    warehouse_id: uuid.UUID | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """`active`: open, being picked, or picked and waiting to be packed."""
    stmt = select(PickList).where(PickList.tenant_id == tenant.tenant_id)
    if status == "active":
        stmt = stmt.where(
            PickList.status.in_([PickStatus.OPEN, PickStatus.PICKING, PickStatus.PICKED])
        )
    elif status != "all":
        stmt = stmt.where(PickList.status == status)
    if warehouse_id:
        stmt = stmt.where(PickList.warehouse_id == warehouse_id)
    rows = list(await session.scalars(stmt.order_by(PickList.created_at.desc()).limit(limit)))
    return [await _pick_out(session, tenant.tenant_id, pl) for pl in rows]


@picks_router.post("", response_model=PickListOut, status_code=201)
async def create_pick_list(
    body: PickListIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Reserve stock for a store order, bin by bin in walking order."""
    pl = await picking.create_pick_list(session, tenant.tenant_id, body.order_id, body.warehouse_id)
    return await _pick_out(session, tenant.tenant_id, pl)


@picks_router.get("/{pick_list_id}", response_model=PickListOut)
async def get_pick_list(
    pick_list_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    return await _pick_out(
        session,
        tenant.tenant_id,
        await picking.get_pick_list(session, tenant.tenant_id, pick_list_id),
    )


@picks_router.post("/{pick_list_id}/scan", response_model=ScanOut)
async def scan(
    pick_list_id: uuid.UUID,
    body: ScanIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    pl = await picking.get_pick_list(session, tenant.tenant_id, pick_list_id)
    r = await picking.scan(session, tenant.tenant_id, pl, body.code, body.quantity)
    return ScanOut(
        line_id=r.line.id,
        sku=r.product.sku,
        bin_code=r.bin.code,
        picked=r.line.picked,
        quantity=r.line.quantity,
        done=r.done,
        pick_list=await _pick_out(session, tenant.tenant_id, pl),
    )


@picks_router.put("/{pick_list_id}/lines/{line_id}", response_model=PickListOut)
async def set_picked(
    pick_list_id: uuid.UUID,
    line_id: uuid.UUID,
    body: PickedIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    pl = await picking.get_pick_list(session, tenant.tenant_id, pick_list_id)
    await picking.set_picked(session, tenant.tenant_id, pl, line_id, body.picked)
    return await _pick_out(session, tenant.tenant_id, pl)


@picks_router.post("/{pick_list_id}/complete", response_model=PickListOut)
async def complete_pick(
    pick_list_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """All picked: the stock leaves its bins."""
    pl = await picking.get_pick_list(session, tenant.tenant_id, pick_list_id)
    await picking.complete(session, tenant.tenant_id, pl)
    return await _pick_out(session, tenant.tenant_id, pl)


@picks_router.post("/{pick_list_id}/pack", response_model=PickListOut)
async def pack(
    pick_list_id: uuid.UUID,
    body: PackIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Boxed: makes the order's shipment with this weight and size, ready for rates."""
    pl = await picking.get_pick_list(session, tenant.tenant_id, pick_list_id)
    await picking.pack(session, tenant.tenant_id, pl, **body.model_dump())
    return await _pick_out(session, tenant.tenant_id, pl)


@picks_router.post("/{pick_list_id}/cancel", response_model=PickListOut)
async def cancel_pick(
    pick_list_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Releases the reserved stock; picked stock goes back to its bins."""
    pl = await picking.get_pick_list(session, tenant.tenant_id, pick_list_id)
    await picking.cancel(session, tenant.tenant_id, pl)
    return await _pick_out(session, tenant.tenant_id, pl)


# ---------------------------------------------------------------- cycle counts


class CountIn(BaseModel):
    warehouse_id: uuid.UUID
    bin_ids: list[uuid.UUID] = Field(
        default_factory=list, max_length=200, description="Empty: the bins that are due"
    )


class CountLineIn(BaseModel):
    bin_id: uuid.UUID
    product_id: uuid.UUID | None = None
    code: str | None = Field(
        default=None, max_length=64, description="Scanned barcode or SKU, instead of product_id"
    )
    counted: int = Field(ge=0, le=1_000_000)
    reason: str = Field(default="", max_length=200)


class CountLineOut(BaseModel):
    id: uuid.UUID
    bin_id: uuid.UUID
    bin_code: str
    product_id: uuid.UUID
    sku: str
    name: str
    barcode: str
    counted: int | None
    expected: int | None = Field(description="Hidden (null) while the count is open: blind count")
    difference: int | None
    reason: str


class CountOut(BaseModel):
    id: uuid.UUID
    number: str
    status: CountStatus
    warehouse_id: uuid.UUID
    warehouse_code: str
    created_at: datetime
    completed_at: datetime | None
    completed_by_name: str
    bins: list[BinOut]
    lines: list[CountLineOut]
    lines_counted: int


class CountDone(BaseModel):
    count: CountOut
    differences: int
    units_off: int


async def _count_out(session: AsyncSession, c: CycleCount) -> CountOut:
    rows = await counts.lines_of(session, c)
    w = await session.get(Warehouse, c.warehouse_id)
    bin_ids = [uuid.UUID(x) for x in c.bin_ids or []]
    bins = (
        list(await session.scalars(select(Bin).where(Bin.id.in_(bin_ids)).order_by(Bin.code)))
        if bin_ids
        else []
    )
    done = c.status == CountStatus.COMPLETED
    return CountOut(
        id=c.id,
        number=c.number,
        status=c.status,
        warehouse_id=c.warehouse_id,
        warehouse_code=w.code if w else "",
        created_at=c.created_at,
        completed_at=c.completed_at,
        completed_by_name=c.completed_by_name,
        bins=[
            BinOut(id=b.id, code=b.code, zone=b.zone, last_counted_at=b.last_counted_at)
            for b in bins
        ],
        lines=[
            CountLineOut(
                id=ln.id,
                bin_id=b.id,
                bin_code=b.code,
                product_id=p.id,
                sku=p.sku,
                name=p.name,
                barcode=p.barcode,
                counted=ln.counted,
                expected=ln.expected if done else None,
                difference=(int(ln.counted or 0) - ln.expected) if done else None,
                reason=ln.reason,
            )
            for ln, p, b in rows
        ],
        lines_counted=sum(1 for ln, _, _ in rows if ln.counted is not None),
    )


@counts_router.get("", response_model=list[CountOut])
async def list_counts(
    status: CountStatus | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    stmt = select(CycleCount).where(CycleCount.tenant_id == tenant.tenant_id)
    if status:
        stmt = stmt.where(CycleCount.status == status)
    rows = list(await session.scalars(stmt.order_by(CycleCount.created_at.desc()).limit(limit)))
    return [await _count_out(session, c) for c in rows]


@counts_router.get("/due", response_model=list[BinOut])
async def due(
    warehouse_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Bins not counted within the warehouse's schedule, oldest first."""
    w = await svc.get_warehouse(session, tenant.tenant_id, warehouse_id)
    return [
        BinOut(id=b.id, code=b.code, zone=b.zone, last_counted_at=b.last_counted_at)
        for b in await counts.due_bins(session, tenant.tenant_id, w)
    ]


@counts_router.post("", response_model=CountOut, status_code=201)
async def start_count(
    body: CountIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    w = await svc.get_warehouse(session, tenant.tenant_id, body.warehouse_id)
    c = await counts.start(session, tenant.tenant_id, w, body.bin_ids or None)
    return await _count_out(session, c)


@counts_router.get("/{count_id}", response_model=CountOut)
async def get_count(
    count_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    return await _count_out(session, await counts.get_count(session, tenant.tenant_id, count_id))


@counts_router.post("/{count_id}/lines", response_model=CountOut)
async def record_line(
    count_id: uuid.UUID,
    body: CountLineIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """What was found in a bin. Give product_id, or a scanned code."""
    t = tenant.tenant_id
    c = await counts.get_count(session, t, count_id)
    product_id = body.product_id
    if product_id is None:
        if not body.code:
            raise DomainError("Give product_id or a scanned code")
        found = await svc.find_by_scan(session, t, body.code)
        if len(found) != 1:
            raise DomainError(
                f"No product matches {body.code}"
                if not found
                else f"{body.code} matches several products: pick one"
            )
        product_id = found[0].id
    await counts.record(session, t, c, body.bin_id, product_id, body.counted, body.reason)
    return await _count_out(session, c)


@counts_router.post("/{count_id}/complete", response_model=CountDone)
async def complete_count(
    count_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Differences become stock adjustments (kind "count"); the bins are marked counted."""
    c = await counts.get_count(session, tenant.tenant_id, count_id)
    r = await counts.complete(session, tenant.tenant_id, c)
    return CountDone(
        count=await _count_out(session, c), differences=r.differences, units_off=r.units_off
    )


@counts_router.post("/{count_id}/cancel", response_model=CountOut)
async def cancel_count(
    count_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    c = await counts.get_count(session, tenant.tenant_id, count_id)
    if c.status != CountStatus.OPEN:
        raise DomainError(f"Count {c.number} is {c.status}")
    c.status = CountStatus.CANCELLED
    await session.commit()
    return await _count_out(session, c)


# ---------------------------------------------------------------- stock sync to stores


class StockSyncPatch(BaseModel):
    sync_stock: bool


class ChannelStockOut(BaseModel):
    product_id: uuid.UUID
    sku: str
    name: str
    available: int
    sent: int | None = Field(description="Last number the store accepted (null: never)")
    pushed_at: datetime | None
    error: str


class ChannelStockPage(BaseModel):
    sync_stock: bool
    stock_synced_at: datetime | None
    stock_error: str
    shopify_scopes: list[str] = Field(description="Extra app scopes Shopify stores need for this")
    products: list[ChannelStockOut]


class StockSyncOut(BaseModel):
    sent: int
    unchanged: int
    not_in_store: int
    failed: int


async def _channel_stock(session: AsyncSession, t: uuid.UUID, ch: SalesChannel) -> ChannelStockPage:
    products = list(
        await session.scalars(
            select(Product)
            .where(
                Product.tenant_id == t,
                Product.customer_id == ch.customer_id,
                Product.is_active.is_(True),
            )
            .order_by(Product.sku)
        )
    )
    levels = await svc.stock_for(session, t, products)
    rows = {
        r.product_id: r
        for r in await session.scalars(select(ChannelStock).where(ChannelStock.channel_id == ch.id))
    }
    return ChannelStockPage(
        sync_stock=ch.sync_stock,
        stock_synced_at=ch.stock_synced_at,
        stock_error=ch.stock_error,
        shopify_scopes=list(STOCK_SCOPES),
        products=[
            ChannelStockOut(
                product_id=p.id,
                sku=p.sku,
                name=p.name,
                available=levels[p.id].available,
                sent=rows[p.id].quantity if p.id in rows else None,
                pushed_at=rows[p.id].pushed_at if p.id in rows else None,
                error=rows[p.id].error if p.id in rows else "",
            )
            for p in products
        ],
    )


@channel_stock_router.get("/{channel_id}/stock", response_model=ChannelStockPage)
async def channel_stock(
    channel_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """What the store was last told about each of its customer's products."""
    ch = await orders.get_store(session, tenant.tenant_id, channel_id)
    return await _channel_stock(session, tenant.tenant_id, ch)


@channel_stock_router.patch("/{channel_id}/stock", response_model=ChannelStockPage)
async def set_stock_sync(
    channel_id: uuid.UUID,
    body: StockSyncPatch,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Turn stock sync on or off for a store."""
    ch = await orders.get_store(session, tenant.tenant_id, channel_id)
    ch.sync_stock = body.sync_stock
    await session.commit()
    return await _channel_stock(session, tenant.tenant_id, ch)


@channel_stock_router.post("/{channel_id}/stock/sync", response_model=StockSyncOut)
async def sync_stock_now(
    channel_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Send every product's available quantity to the store now (all of them, not only changes)."""
    ch = await orders.get_store(session, tenant.tenant_id, channel_id)
    if not ch.sync_stock:
        raise DomainError("Turn stock sync on for this store first")
    r = await sync.sync_channel(session, tenant.tenant_id, ch, force=True)
    return StockSyncOut(
        sent=r.sent, unchanged=r.unchanged, not_in_store=r.not_in_store, failed=r.failed
    )


ROUTERS = [
    warehouses_router,
    products_router,
    inventory_router,
    picks_router,
    counts_router,
    channel_stock_router,
]
