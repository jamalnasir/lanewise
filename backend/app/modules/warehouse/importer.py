"""Product CSV or Excel import: products (per customer, matched by SKU) and their opening stock.

Preview first (columns get a suggested field each; rows are counted as new, updated or needing
a fix), then import with the confirmed mapping. Existing products get the columns the file has
filled in. A quantity is opening stock: it's received into a bin only for products with no
stock yet, so importing the same file twice never doubles the stock.
"""

import re
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal, InvalidOperation
from difflib import SequenceMatcher
from typing import Literal

from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.modules.crm.importer import Table, parse_csv
from app.modules.crm.models import Customer
from app.modules.warehouse import service as svc
from app.modules.warehouse.export import READ_ONLY
from app.modules.warehouse.models import (
    Bin,
    KitComponent,
    Movement,
    MovementKind,
    Product,
    ProductImport,
    StockLevel,
    Warehouse,
)

MIN_MATCH = 55

Target = Literal[
    "sku",
    "name",
    "customer",
    "barcode",
    "weight_lb",
    "length_in",
    "width_in",
    "height_in",
    "unit_value",
    "hs_code",
    "origin_country",
    "low_stock_at",
    "quantity",
    "bin",
    "skip",
]

SYNONYMS: dict[str, list[str]] = {
    "sku": ["sku", "item", "item code", "product code", "item number", "part number", "code"],
    "name": ["name", "product", "product name", "title", "description", "item name"],
    "customer": ["customer", "client", "owner", "account", "merchant", "brand"],
    "barcode": ["barcode", "upc", "ean", "gtin", "bar code"],
    "weight_lb": ["weight", "weight lb", "weight lbs", "lb", "lbs", "pounds"],
    "length_in": ["length", "length in", "l"],
    "width_in": ["width", "width in", "w"],
    "height_in": ["height", "height in", "h"],
    "unit_value": ["value", "unit value", "price", "cost", "unit price", "unit cost"],
    "hs_code": ["hs code", "hs", "tariff code", "hts", "harmonized code"],
    "origin_country": ["origin", "country of origin", "origin country", "made in", "coo"],
    "low_stock_at": [
        "low stock",
        "reorder point",
        "reorder level",
        "min",
        "minimum",
        "low stock at",
    ],
    "quantity": ["quantity", "qty", "on hand", "stock", "opening stock", "count", "units"],
    "bin": ["bin", "location", "bin location", "shelf", "slot", "bin code"],
}
TEXT_LIMITS = {"sku": 64, "name": 200, "customer": 200, "barcode": 64, "bin": 40}
DECIMALS = {
    "weight_lb": Decimal(10_000),
    "length_in": Decimal(1_000),
    "width_in": Decimal(1_000),
    "height_in": Decimal(1_000),
    "unit_value": Decimal(1_000_000),
}
UPDATABLE = (
    "name",
    "barcode",
    "weight_lb",
    "length_in",
    "width_in",
    "height_in",
    "unit_value",
    "hs_code",
    "origin_country",
    "low_stock_at",
)
LABELS = {
    "weight_lb": "Weight",
    "length_in": "Length",
    "width_in": "Width",
    "height_in": "Height",
    "unit_value": "Unit value",
}


# ---------------------------------------------------------------- schemas


class ProductImportFileIn(BaseModel):
    filename: str = Field(default="products.csv", max_length=200)
    data_base64: str = Field(
        description="The CSV or Excel (.xlsx, first sheet) file, base64-encoded "
        "(max 2 MB, 5,000 rows)"
    )
    customer_id: uuid.UUID | None = Field(
        default=None,
        description="Whose products these are, for rows without a customer column value",
    )
    warehouse_id: uuid.UUID | None = Field(
        default=None, description="Where opening stock goes (needed when a quantity is mapped)"
    )
    bin_id: uuid.UUID | None = Field(
        default=None, description="Bin for opening stock on rows without a bin column value"
    )
    create_bins: bool = Field(
        default=False,
        description="Create bins the file names that the warehouse doesn't have yet",
    )
    set_stock: bool = Field(
        default=False,
        description="For products that already have stock, set the bin's quantity to the "
        "file's number (recorded as an adjustment). Without a bin column or bin, a product "
        "in one bin of the warehouse uses that bin.",
    )


class ProductImportPreviewIn(ProductImportFileIn):
    mapping: dict[str, Target] | None = Field(
        default=None, description="Count with this mapping instead of the suggested one"
    )


class ProductImportIn(ProductImportFileIn):
    mapping: dict[str, Target] = Field(description="File column → field")


class ProductImportColumn(BaseModel):
    column: str
    target: Target
    match: int = Field(description="How sure the suggested mapping is, 0-100")
    samples: list[str]


class ProductImportRowNote(BaseModel):
    row: int
    reason: str


class ProductImportPreviewOut(BaseModel):
    columns: list[ProductImportColumn]
    rows: int
    new: int
    updated: int = Field(description="Products that already exist (same customer and SKU)")
    needs_fix: int
    stocked: int = Field(description="Products that get opening stock")
    units: int = Field(description="Opening stock in total")
    stock_ignored: int = Field(description="Quantities ignored: the product already has stock")
    stock_set: int = Field(description="Products whose stock is set from the file (set_stock)")
    stock_change: int = Field(description="Net units those adjustments add (negative: remove)")
    new_bins: list[str] = Field(description="Bins the import would create (with create_bins)")
    problems: list[str] = Field(description="First few rows that need a fix, with the reason")


class ProductImportStockChange(BaseModel):
    row: int
    sku: str
    bin_code: str
    before: int
    after: int


class ProductImportOut(BaseModel):
    import_id: uuid.UUID = Field(description="Undo it with POST /v1/products/imports/{id}/undo")
    created: int
    updated: int
    stocked: int
    units: int
    bins_created: list[str]
    skipped: list[ProductImportRowNote] = Field(description="Rows not imported, and why")
    stock_ignored: list[ProductImportRowNote] = Field(
        description="Rows whose quantity was ignored because the product already had stock"
    )
    stock_set: list[ProductImportStockChange] = Field(
        description="Bins whose quantity was set from the file (set_stock), as adjustments"
    )


# ---------------------------------------------------------------- mapping


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def _score(column: str, target: str) -> int:
    col = _norm(column)
    best = 0.0
    for syn in SYNONYMS[target]:
        if col == syn:
            return 100
        best = max(best, SequenceMatcher(None, col, syn).ratio())
    return round(best * 100)


def suggest_mapping(columns: list[str]) -> dict[str, tuple[str, int]]:
    """Best field per column (each field used once), with a match percentage."""
    scored = sorted(((_score(c, t), c, t) for c in columns for t in SYNONYMS), key=lambda x: -x[0])
    # Stock columns of our own export are read-only: never imported.
    out: dict[str, tuple[str, int]] = {c: ("skip", 0) for c in columns if c in READ_ONLY}
    used: set[str] = set()
    for score, col, target in scored:
        if score < MIN_MATCH or col in out or target in used:
            continue
        out[col] = (target, score)
        used.add(target)
    for c in columns:
        out.setdefault(c, ("skip", 0))
    return out


def _check_mapping(mapping: dict[str, str]) -> None:
    targets = [t for t in mapping.values() if t != "skip"]
    if "sku" not in targets:
        raise DomainError("Map one column to the SKU")
    dupes = {t for t in targets if targets.count(t) > 1}
    if dupes:
        raise DomainError(f"Each field can come from one column only ({', '.join(sorted(dupes))})")


# ---------------------------------------------------------------- rows


@dataclass
class Row:
    number: int  # 1-based data row (the header is row 0)
    text: dict[str, str] = field(default_factory=dict)
    values: dict[str, object] = field(default_factory=dict)  # parsed product fields
    quantity: int = 0
    has_quantity: bool = False  # the file gives a quantity (0 counts with set_stock)
    customer_id: uuid.UUID | None = None
    bin_id: uuid.UUID | None = None
    new_bin: str = ""  # a bin to create first (create_bins)
    problem: str = ""
    action: str = ""  # receive | set | same | ignored | kit (see _plan_stock)
    before: int = 0  # set: the bin's quantity now


@dataclass
class Context:
    customers: dict[str, uuid.UUID]  # lower-cased name -> id
    default_customer: uuid.UUID | None
    bins: dict[str, uuid.UUID]  # bin code -> id, in the chosen warehouse
    default_bin: uuid.UUID | None
    warehouse_code: str
    has_warehouse: bool
    retired: set[str] = field(default_factory=set)  # bin codes no longer in use
    create_bins: bool = False
    set_stock: bool = False
    warehouse_id: uuid.UUID | None = None


def _number(row: Row, key: str) -> str:
    raw = row.text[key]
    try:
        v = Decimal(re.sub(r"[$,\s]", "", raw))
    except InvalidOperation:
        return f"{LABELS[key]} “{raw}” isn't a number"
    if not v.is_finite() or v < 0 or v > DECIMALS[key]:
        return f"{LABELS[key]} {raw} is out of range"
    row.values[key] = v.quantize(Decimal("0.01") if key == "unit_value" else Decimal("0.001"))
    return ""


def _whole(raw: str, what: str) -> tuple[int | None, str]:
    cleaned = re.sub(r"[,\s]", "", raw)
    try:
        v = Decimal(cleaned)
    except InvalidOperation:
        return None, f"{what} “{raw}” isn't a whole number"
    if not v.is_finite() or v != v.to_integral_value() or v < 0 or v > 1_000_000:
        return None, f"{what} {raw} must be a whole number from 0 to 1,000,000"
    return int(v), ""


def _check(row: Row, ctx: Context) -> str:
    t = row.text
    if not t.get("sku"):
        return "Missing SKU"
    if "customer" in t:
        cid = ctx.customers.get(t["customer"].lower())
        if cid is None:
            return f"No customer named “{t['customer']}”"
        row.customer_id = cid
    else:
        row.customer_id = ctx.default_customer
    if row.customer_id is None:
        return "No customer: pick one for the file or map a customer column"
    for key in ("name", "barcode"):
        if key in t:
            row.values[key] = t[key]
    for key in DECIMALS:
        if key in t and (msg := _number(row, key)):
            return msg
    if "hs_code" in t:
        if not re.fullmatch(r"[0-9.]{1,10}", t["hs_code"]):
            return f"HS code “{t['hs_code']}” should be digits (up to 10)"
        row.values["hs_code"] = t["hs_code"]
    if "origin_country" in t:
        if not re.fullmatch(r"[A-Za-z]{2}", t["origin_country"]):
            return f"Country of origin “{t['origin_country']}” should be a 2-letter code (US, CN)"
        row.values["origin_country"] = t["origin_country"].upper()
    if "low_stock_at" in t:
        n, msg = _whole(t["low_stock_at"], "Low-stock level")
        if msg:
            return msg
        row.values["low_stock_at"] = n
    if "quantity" in t:
        n, msg = _whole(t["quantity"], "Quantity")
        if msg:
            return msg
        row.quantity = n or 0
        row.has_quantity = True
    if row.quantity or (ctx.set_stock and row.has_quantity):
        if not ctx.has_warehouse:
            return "Pick the warehouse that opening stock goes into"
        if "bin" in t:
            code = t["bin"].strip().upper()
            row.bin_id = ctx.bins.get(code)
            if row.bin_id is None:
                if code in ctx.retired:
                    return f"Bin {code} in {ctx.warehouse_code} is retired"
                if not ctx.create_bins:
                    return f"No bin {code} in {ctx.warehouse_code}: add it, or create missing bins"
                if not svc.CODE.match(code):
                    return f"Bin {code}: codes use letters, digits and - . _ /"
                row.new_bin = code
        else:
            row.bin_id = ctx.default_bin  # none yet: _plan_stock decides (or asks for one)
    return ""


def _rows(table: Table, mapping: dict[str, str], ctx: Context) -> list[Row]:
    index = {c: i for i, c in enumerate(table.columns)}
    out: list[Row] = []
    seen: dict[tuple[uuid.UUID, str], int] = {}
    for n, raw in enumerate(table.rows, start=1):
        row = Row(number=n)
        for col, target in mapping.items():
            if target == "skip" or col not in index:
                continue
            value = raw[index[col]].strip()
            if value:
                row.text[target] = value[: TEXT_LIMITS.get(target, 200)]
        row.problem = _check(row, ctx)
        if not row.problem:
            key = (row.customer_id, row.text["sku"])  # type: ignore[assignment]
            if key in seen:
                row.problem = f"SKU {row.text['sku']} is already in row {seen[key]}"
            else:
                seen[key] = n
        out.append(row)
    return out


async def _context(session: AsyncSession, t: uuid.UUID, body: ProductImportFileIn) -> Context:
    customers = {
        name.strip().lower(): cid
        for cid, name in (
            await session.execute(select(Customer.id, Customer.name).where(Customer.tenant_id == t))
        ).all()
    }
    if body.customer_id is not None and body.customer_id not in customers.values():
        raise NotFound("Customer not found")
    bins: dict[str, uuid.UUID] = {}
    retired: set[str] = set()
    code = ""
    if body.warehouse_id is not None:
        w = await session.scalar(
            select(Warehouse).where(Warehouse.tenant_id == t, Warehouse.id == body.warehouse_id)
        )
        if w is None or not w.is_active:
            raise NotFound("Warehouse not found")
        code = w.code
        all_bins = list(
            await session.scalars(select(Bin).where(Bin.tenant_id == t, Bin.warehouse_id == w.id))
        )
        bins = {b.code: b.id for b in all_bins if b.is_active}
        retired = {b.code for b in all_bins if not b.is_active}
    if body.bin_id is not None and body.bin_id not in bins.values():
        raise DomainError("Pick a bin in the chosen warehouse")
    return Context(
        customers=customers,
        default_customer=body.customer_id,
        bins=bins,
        default_bin=body.bin_id,
        warehouse_code=code,
        has_warehouse=body.warehouse_id is not None,
        retired=retired if body.warehouse_id is not None else set(),
        create_bins=body.create_bins,
        set_stock=body.set_stock and body.warehouse_id is not None,
        warehouse_id=body.warehouse_id,
    )


async def _existing(
    session: AsyncSession, t: uuid.UUID, rows: list[Row]
) -> tuple[dict[tuple[uuid.UUID, str], Product], set[uuid.UUID]]:
    """Products the file names that already exist, and which of them have stock."""
    keys = {(r.customer_id, r.text["sku"]) for r in rows if not r.problem}
    if not keys:
        return {}, set()
    customers = {c for c, _ in keys}
    found = {
        (p.customer_id, p.sku): p
        for p in await session.scalars(
            select(Product).where(Product.tenant_id == t, Product.customer_id.in_(customers))
        )
        if (p.customer_id, p.sku) in keys
    }
    stocked: set[uuid.UUID] = set()
    if found:
        stocked = set(
            await session.scalars(
                select(StockLevel.product_id)
                .where(
                    StockLevel.tenant_id == t,
                    StockLevel.product_id.in_([p.id for p in found.values()]),
                )
                .group_by(StockLevel.product_id)
                .having(func.sum(StockLevel.quantity) > 0)
            )
        )
    return found, stocked


async def _plan_stock(
    session: AsyncSession,
    t: uuid.UUID,
    rows: list[Row],
    existing: dict[tuple[uuid.UUID, str], Product],
    has_stock: set[uuid.UUID],
    ctx: Context,
) -> None:
    """What each row's quantity does: opening stock for products without stock ("receive"),
    or with set_stock, the bin's new quantity for products with stock ("set", or "same" when
    it already matches). Otherwise it's ignored. Rows that can't be placed get a problem."""
    stocked = [p.id for p in existing.values() if p.id in has_stock]
    levels: dict[uuid.UUID, dict[uuid.UUID, int]] = {}
    if ctx.set_stock and stocked:
        for pid, bid, qty in (
            await session.execute(
                select(StockLevel.product_id, StockLevel.bin_id, StockLevel.quantity)
                .join(Bin, Bin.id == StockLevel.bin_id)
                .where(
                    StockLevel.tenant_id == t,
                    StockLevel.product_id.in_(stocked),
                    Bin.warehouse_id == ctx.warehouse_id,
                )
            )
        ).all():
            levels.setdefault(pid, {})[bid] = qty
    codes = {v: k for k, v in ctx.bins.items()}
    for row in rows:
        if row.problem or not row.has_quantity:
            continue
        p = existing.get((row.customer_id, row.text["sku"]))  # type: ignore[arg-type]
        if p is not None and p.is_kit:
            row.action = "kit" if row.quantity or ctx.set_stock else ""
        elif p is not None and p.id in has_stock:
            if not ctx.set_stock:
                row.action = "ignored" if row.quantity else ""
                continue
            here = {b: q for b, q in levels.get(p.id, {}).items() if q > 0}
            if row.bin_id is None and not row.new_bin:
                if len(here) != 1:
                    where = ctx.warehouse_code
                    if here:
                        found = ", ".join(sorted(codes.get(b, "?") for b in here))
                        row.problem = f"{p.sku} is in {len(here)} bins in {where} ({found})"
                    else:
                        row.problem = f"{p.sku} has no stock in {where}"
                    row.problem += ": map a bin column or pick a bin"
                    continue
                row.bin_id = next(iter(here))
            row.before = 0 if row.new_bin else levels.get(p.id, {}).get(row.bin_id, 0)  # type: ignore[arg-type]
            row.action = "same" if row.before == row.quantity else "set"
        elif row.quantity:
            if row.bin_id is None and not row.new_bin:
                row.problem = "No bin: pick a bin for opening stock or map a bin column"
                continue
            row.action = "receive"


# ---------------------------------------------------------------- preview / import


async def preview(
    session: AsyncSession, t: uuid.UUID, body: ProductImportPreviewIn
) -> ProductImportPreviewOut:
    table = parse_csv(body.data_base64, "products")
    suggested = suggest_mapping(table.columns)
    mapping = {c: tgt for c, (tgt, _) in suggested.items()}
    if body.mapping is not None:
        mapping = {c: body.mapping.get(c, "skip") for c in table.columns}
    ctx = await _context(session, t, body)
    new = updated = fix = stocked_n = units = ignored = set_n = change = 0
    problems: list[str] = []
    new_bins: set[str] = set()
    if "sku" in mapping.values():
        rows = _rows(table, mapping, ctx)
        existing, has_stock = await _existing(session, t, rows)
        await _plan_stock(session, t, rows, existing, has_stock, ctx)
        for row in rows:
            if row.problem:
                fix += 1
                if len(problems) < 5:
                    problems.append(f"Row {row.number}: {row.problem}")
                continue
            p = existing.get((row.customer_id, row.text["sku"]))  # type: ignore[arg-type]
            if p is None:
                if "name" not in row.values:
                    fix += 1
                    if len(problems) < 5:
                        problems.append(f"Row {row.number}: A new product needs a name")
                    continue
                new += 1
            else:
                updated += 1
            if row.action in ("ignored", "kit"):
                ignored += 1
            elif row.action == "set":
                set_n += 1
                change += row.quantity - row.before
            elif row.action == "receive":
                stocked_n += 1
                units += row.quantity
            if row.new_bin and row.action in ("receive", "set"):
                new_bins.add(row.new_bin)
    else:
        fix = len(table.rows)
        problems.append("No column looks like the SKU; pick one below")
    index = {c: i for i, c in enumerate(table.columns)}
    return ProductImportPreviewOut(
        columns=[
            ProductImportColumn(
                column=c,
                target=suggested[c][0],  # type: ignore[arg-type]
                match=suggested[c][1],
                samples=[r[index[c]] for r in table.rows[:3] if r[index[c]].strip()],
            )
            for c in table.columns
        ],
        rows=len(table.rows),
        new=new,
        updated=updated,
        needs_fix=fix,
        stocked=stocked_n,
        units=units,
        stock_ignored=ignored,
        stock_set=set_n,
        stock_change=change,
        new_bins=sorted(new_bins),
        problems=problems,
    )


async def run_import(
    session: AsyncSession, t: uuid.UUID, body: ProductImportIn
) -> ProductImportOut:
    table = parse_csv(body.data_base64, "products")
    mapping = {c: tgt for c, tgt in body.mapping.items() if c in table.columns}
    _check_mapping(mapping)
    ctx = await _context(session, t, body)
    rows = _rows(table, mapping, ctx)
    existing, has_stock = await _existing(session, t, rows)
    await _plan_stock(session, t, rows, existing, has_stock, ctx)
    # Bins to create: only for rows whose stock will actually go there.
    wanted_bins: list[str] = []
    for r in rows:
        if not r.new_bin or r.problem or r.action not in ("receive", "set"):
            continue
        p = existing.get((r.customer_id, r.text["sku"]))  # type: ignore[arg-type]
        if p is None and "name" not in r.values:
            continue  # a new product without a name is skipped
        if r.new_bin not in wanted_bins:
            wanted_bins.append(r.new_bin)
    made: list[str] = []
    if wanted_bins and body.warehouse_id is not None:
        made = [b.code for b in await svc.add_bins(session, t, body.warehouse_id, wanted_bins, "")]
        codes = {
            b.code: b.id
            for b in await session.scalars(
                select(Bin).where(Bin.warehouse_id == body.warehouse_id, Bin.code.in_(wanted_bins))
            )
        }
        for r in rows:
            if r.new_bin:
                r.bin_id = codes.get(r.new_bin)
    created = updated = stocked_n = units = 0
    skipped: list[ProductImportRowNote] = []
    ignored: list[ProductImportRowNote] = []
    changes: list[ProductImportStockChange] = []
    batch = ProductImport(
        tenant_id=t, filename=body.filename[:200], created_by_name=svc.actor_name()[:120]
    )
    created_ids: list[str] = []
    field_changes: dict[str, dict[str, list]] = {}
    movement_ids: list[str] = []
    bins: dict[uuid.UUID, Bin] = {}
    reference = f"Import {body.filename}"[:80]
    for row in rows:
        if row.problem:
            skipped.append(ProductImportRowNote(row=row.number, reason=row.problem))
            continue
        sku = row.text["sku"]
        p = existing.get((row.customer_id, sku))  # type: ignore[arg-type]
        if p is None:
            if "name" not in row.values:
                skipped.append(
                    ProductImportRowNote(row=row.number, reason="A new product needs a name")
                )
                continue
            p = Product(tenant_id=t, customer_id=row.customer_id, sku=sku, **row.values)
            session.add(p)
            await session.flush()
            created += 1
            created_ids.append(str(p.id))
        else:
            mine: dict[str, list] = {}
            for key in UPDATABLE:
                if key in row.values and _text(getattr(p, key)) != _text(row.values[key]):
                    mine[key] = [_text(getattr(p, key)), _text(row.values[key])]
                    setattr(p, key, row.values[key])
            if not p.is_active:  # importing a retired product brings it back
                mine["is_active"] = ["false", "true"]
                p.is_active = True
            if mine:
                field_changes[str(p.id)] = mine
            p.stock_changed_at = utcnow()  # a new low-stock level: stores get re-told
            updated += 1
        if row.action == "kit":
            ignored.append(
                ProductImportRowNote(
                    row=row.number, reason=f"{sku} is a kit: its stock comes from its parts"
                )
            )
        elif row.action == "ignored":
            ignored.append(
                ProductImportRowNote(
                    row=row.number,
                    reason=f"{sku} already has stock: turn on setting stock from the file, "
                    "or receive or count it instead",
                )
            )
        elif row.action == "set":
            if row.bin_id not in bins:
                bins[row.bin_id] = await svc.get_bin(session, t, row.bin_id)  # type: ignore[arg-type]
            b = bins[row.bin_id]  # type: ignore[index]
            m = await svc.move(
                session,
                t,
                p,
                b,
                row.quantity - row.before,
                MovementKind.ADJUST,
                reason="Set from an import file",
                reference=reference,
            )
            movement_ids.append(str(m.id))
            changes.append(
                ProductImportStockChange(
                    row=row.number, sku=sku, bin_code=b.code, before=row.before, after=row.quantity
                )
            )
        elif row.action == "receive":
            if row.bin_id not in bins:
                bins[row.bin_id] = await svc.get_bin(session, t, row.bin_id)  # type: ignore[arg-type]
            m = await svc.move(
                session,
                t,
                p,
                bins[row.bin_id],  # type: ignore[index]
                row.quantity,
                MovementKind.RECEIVE,
                reason="Opening stock",
                reference=reference,
            )
            movement_ids.append(str(m.id))
            has_stock.add(p.id)
            stocked_n += 1
            units += row.quantity
    batch.created, batch.updated, batch.units, batch.stock_set = (
        created,
        updated,
        units,
        len(changes),
    )
    batch.created_ids, batch.changes, batch.movement_ids = created_ids, field_changes, movement_ids
    session.add(batch)
    await session.flush()
    record_event(
        session,
        t,
        "products.imported",
        str(batch.id),
        {
            "file": body.filename,
            "created": created,
            "updated": updated,
            "units": units,
            "stock_set": len(changes),
            "bins_created": len(made),
            "skipped": len(skipped),
        },
    )
    await session.commit()
    return ProductImportOut(
        import_id=batch.id,
        created=created,
        updated=updated,
        stocked=stocked_n,
        units=units,
        skipped=skipped,
        stock_ignored=ignored,
        stock_set=changes,
        bins_created=made,
    )


# ---------------------------------------------------------------- undo


def _text(v: object) -> str:
    """A field's value as stored in an import's record (compared as text)."""
    if isinstance(v, Decimal):
        return format(v.normalize(), "f")
    return "" if v is None else str(v)


def _value(field_name: str, text: str) -> object:
    if field_name in DECIMALS:
        return Decimal(text or "0")
    if field_name == "low_stock_at":
        return int(text or 0)
    if field_name == "is_active":
        return text == "true"
    return text


class ProductImportSummary(BaseModel):
    id: uuid.UUID
    filename: str
    created_at: datetime
    created_by_name: str
    created: int
    updated: int
    units: int
    stock_set: int
    undone_at: datetime | None
    undone_by_name: str
    can_undo: bool
    blocked_by: list[str] = Field(description="Why it can't be undone (empty when it can)")


class ProductImportUndoOut(BaseModel):
    retired: int = Field(description="Products the import created, now retired")
    restored: int = Field(description="Products whose details were put back")
    movements_reversed: int
    units_reversed: int = Field(description="Units taken back off (or put back on) the shelves")
    batch: ProductImportSummary


async def _blockers(session: AsyncSession, t: uuid.UUID, b: ProductImport) -> list[str]:
    """What stops an undo: anything that happened to the import's products since."""
    if b.undone_at is not None:
        return ["It was already undone"]
    created = {uuid.UUID(x) for x in b.created_ids}
    changed = {uuid.UUID(x) for x in b.changes}
    moved = {uuid.UUID(x) for x in b.movement_ids}
    mine = (
        list(await session.scalars(select(Movement).where(Movement.id.in_(moved)))) if moved else []
    )
    ids = created | changed | {m.product_id for m in mine}
    if not ids:
        return ["It changed nothing"]
    products = {
        p.id: p
        for p in await session.scalars(
            select(Product).where(Product.tenant_id == t, Product.id.in_(ids))
        )
    }
    out: list[str] = []
    later = await session.scalars(
        select(Movement).where(
            Movement.tenant_id == t,
            Movement.product_id.in_(ids),
            Movement.created_at >= b.created_at,
            Movement.id.not_in(moved) if moved else Movement.id.is_not(None),
        )
    )
    skus = sorted({products[m.product_id].sku for m in later if m.product_id in products})
    if skus:
        out.append(f"Stock has moved since for {', '.join(skus[:5])}")
    edited = sorted(
        products[uuid.UUID(pid)].sku
        for pid, fields in b.changes.items()
        if uuid.UUID(pid) in products
        and any(
            _text(getattr(products[uuid.UUID(pid)], f)) != new for f, (_, new) in fields.items()
        )
    )
    if edited:
        out.append(f"Edited since: {', '.join(edited[:5])}")
    in_kits = (
        set(
            await session.scalars(
                select(KitComponent.component_id).where(KitComponent.component_id.in_(created))
            )
        )
        if created
        else set()
    )
    kits = sorted(
        products[i].sku for i in created if i in products and (products[i].is_kit or i in in_kits)
    )
    if kits:
        out.append(f"Now part of a kit: {', '.join(kits[:5])}")
    return out


async def _summary(session: AsyncSession, t: uuid.UUID, b: ProductImport) -> ProductImportSummary:
    blocked = await _blockers(session, t, b)
    return ProductImportSummary(
        id=b.id,
        filename=b.filename,
        created_at=b.created_at,
        created_by_name=b.created_by_name,
        created=b.created,
        updated=b.updated,
        units=b.units,
        stock_set=b.stock_set,
        undone_at=b.undone_at,
        undone_by_name=b.undone_by_name,
        can_undo=not blocked,
        blocked_by=blocked,
    )


async def recent_imports(
    session: AsyncSession, t: uuid.UUID, limit: int = 10
) -> list[ProductImportSummary]:
    rows = await session.scalars(
        select(ProductImport)
        .where(ProductImport.tenant_id == t)
        .order_by(ProductImport.created_at.desc())
        .limit(limit)
    )
    return [await _summary(session, t, b) for b in rows]


async def undo_import(
    session: AsyncSession, t: uuid.UUID, import_id: uuid.UUID
) -> ProductImportUndoOut:
    """Reverses an import, all or nothing: its stock movements (as adjustments, so the ledger
    keeps both), the details it changed, and the products it created (retired, since their
    history stays in the ledger)."""
    b = await session.scalar(
        select(ProductImport).where(ProductImport.tenant_id == t, ProductImport.id == import_id)
    )
    if b is None:
        raise NotFound("Import not found")
    blocked = await _blockers(session, t, b)
    if blocked:
        raise DomainError("This import can't be undone: " + "; ".join(blocked))
    reference = f"Undo import {b.filename}"[:80]
    moved = [uuid.UUID(x) for x in b.movement_ids]
    units = 0
    if moved:
        for m in await session.scalars(
            select(Movement).where(Movement.id.in_(moved)).order_by(Movement.created_at.desc())
        ):
            p = await session.get(Product, m.product_id)
            bin_ = await session.get(Bin, m.bin_id)
            await svc.move(
                session,
                t,
                p,  # type: ignore[arg-type]
                bin_,  # type: ignore[arg-type]
                -m.quantity,
                MovementKind.ADJUST,
                reason="Import undone",
                reference=reference,
            )
            units += abs(m.quantity)
    for pid, fields in b.changes.items():
        p = await session.get(Product, uuid.UUID(pid))
        if p is None:
            continue
        for f, (old, _) in fields.items():
            setattr(p, f, _value(f, old))
        p.stock_changed_at = utcnow()
    retired = 0
    for pid in b.created_ids:
        p = await session.get(Product, uuid.UUID(pid))
        if p is not None and p.is_active:
            p.is_active = False
            p.stock_changed_at = utcnow()
            retired += 1
    b.undone_at, b.undone_by_name = utcnow(), svc.actor_name()[:120]
    record_event(
        session,
        t,
        "products.import_undone",
        str(b.id),
        {"file": b.filename, "retired": retired, "restored": len(b.changes), "units": units},
    )
    await session.commit()
    return ProductImportUndoOut(
        retired=retired,
        restored=len(b.changes),
        movements_reversed=len(moved),
        units_reversed=units,
        batch=await _summary(session, t, b),
    )
