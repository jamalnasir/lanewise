"""Demo warehouse, products and a store with open orders (Bluewater Distribution).

  - warehouse OAK at the Oakland DC, bins A-01-01..A-01-20 and B-01-01..B-01-10
  - five Bluewater products with opening stock; BWL-6 is already low, NPK-4 is short for the
    order that wants it (so a label bought for it shows a shortage)
  - a kit, SET-4 "Dinner set for one" (mug + plate + bowl), sold as one SKU
  - $25 of Lanewise credit (an adjustment, once) so labels can be bought in the demo
  - a WooCommerce store at DEMO_STORE_ADDRESS (answered by a built-in stand-in where demo
    sign-in is on) with seven open orders from made-up buyers (#1047 is for the kit); one
    has a gift-wrap line that isn't a stored product

Used by app.scripts.seed (full seed, which clears first) and `python -m app.scripts.seed
--store` (only this part, adding what's missing: an earlier run's or hand-made data is kept).
"""

from datetime import timedelta
from decimal import Decimal

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crypto import seal_json
from app.core.db import utcnow
from app.modules.bookings.models import BookingRequest
from app.modules.crm.models import Customer
from app.modules.identity.demo import DEMO_STORE_ADDRESS, DEMO_TENANT_ID
from app.modules.insights.models import ReportedException
from app.modules.iot.models import Device, Excursion, Reading
from app.modules.orders.models import ChannelOrder, OrderStatus, Platform, SalesChannel
from app.modules.orders.service import PURPOSE
from app.modules.returns.models import ReturnRequest
from app.modules.warehouse import service as stock
from app.modules.warehouse.models import (
    Bin,
    ChannelStock,
    CountLine,
    CycleCount,
    Movement,
    MovementKind,
    PickLine,
    PickList,
    Product,
    StockLevel,
    Warehouse,
)
from app.modules.workspace.models import Location

T = DEMO_TENANT_ID
CUSTOMER = "Bluewater Distribution"

# sku, name, barcode, weight lb, value $, low-stock level, bin, on hand
PRODUCTS = [
    ("MUG-1", "Ceramic mug, 12 oz", "0012345678905", "1.1", "14.00", 8, "A-01-01", 40),
    ("TMB-20", "Steel tumbler, 20 oz", "0012345678912", "0.9", "22.00", 12, "A-01-04", 48),
    ("PLT-10", "Stoneware plate, 10 in", "0012345678929", "1.6", "18.00", 10, "A-01-05", 36),
    ("BWL-6", "Cereal bowl, 6 in", "0012345678936", "0.8", "12.00", 6, "A-01-06", 4),
    ("NPK-4", "Linen napkins, set of 4", "0012345678943", "0.5", "16.00", 5, "B-01-02", 3),
]
# A kit (bundle) sold as one SKU, made of the products above: sku, name, [(part sku, qty)]
KITS = [("SET-4", "Dinner set for one", [("MUG-1", 1), ("PLT-10", 1), ("BWL-6", 1)])]
# number, buyer, line1, city, postal, days ago, [(sku, title, qty, price)]
ORDERS = [
    ("#1041", "Ava Patel", "2150 Shattuck Ave", "Berkeley", "94704", 3,
     [("MUG-1", "Ceramic mug, 12 oz", 2, "14.00")]),
    ("#1042", "Marcus Lee", "410 Grand Ave", "Oakland", "94610", 2,
     [("TMB-20", "Steel tumbler, 20 oz", 2, "22.00"),
      ("PLT-10", "Stoneware plate, 10 in", 4, "18.00")]),
    ("#1043", "Sofia Ramirez", "1350 E 14th St", "San Leandro", "94577", 2,
     [("BWL-6", "Cereal bowl, 6 in", 2, "12.00")]),
    ("#1044", "Jamal Carter", "2301 Santa Clara Ave", "Alameda", "94501", 1,
     [("NPK-4", "Linen napkins, set of 4", 4, "16.00")]),
    ("#1045", "Hannah Kim", "39200 Paseo Padre Pkwy", "Fremont", "94538", 1,
     [("MUG-1", "Ceramic mug, 12 oz", 1, "14.00"), ("", "Gift wrap", 1, "4.00")]),
    ("#1047", "Priya Shah", "1 Main St", "Pleasanton", "94566", 0,
     [("SET-4", "Dinner set for one", 1, "39.00")]),
    ("#1046", "Leo Nguyen", "22300 Foothill Blvd", "Hayward", "94541", 0,
     [("PLT-10", "Stoneware plate, 10 in", 2, "18.00"),
      ("BWL-6", "Cereal bowl, 6 in", 1, "12.00")]),
]  # fmt: skip


DEMO_CREDIT = Decimal("25.00")  # 500 labels at the $0.05 fee


async def seed_demo_credit(session: AsyncSession) -> str:
    """Starting Lanewise credit for the local demo, so labels can be bought there without a
    card. An adjustment (not a card payment), added once: re-running adds nothing."""
    from app.modules.billing import service as billing

    entry = await billing.adjust(
        session,
        T,
        DEMO_CREDIT,
        "Demo credit (local demo only, not paid)",
        reference=f"demo-credit:{T}",
        by="Lanewise demo",
    )
    w = await billing.wallet(session, T)
    return (
        f"demo credit ${DEMO_CREDIT} added (balance ${w.balance})"
        if entry
        else f"demo credit already there (balance ${w.balance})"
    )


async def clear_store_demo(session: AsyncSession, everything: bool = False) -> None:
    """Removes the warehouse and store data. `everything` (a full seed) also removes requests,
    logged exceptions and sensors, which point at the customers and shipments it replaces."""
    models: list = [
        ChannelStock,
        PickLine,
        PickList,
        CountLine,
        CycleCount,
        Movement,
        StockLevel,
        ChannelOrder,
        SalesChannel,
        Product,
        Bin,
        Warehouse,
    ]
    if everything:
        models += [BookingRequest, ReturnRequest, ReportedException, Excursion, Reading, Device]
    for model in models:
        await session.execute(delete(model).where(model.tenant_id == T))
    await session.flush()


async def seed_store_demo(session: AsyncSession) -> str:
    customer = await session.scalar(
        select(Customer).where(Customer.tenant_id == T, Customer.name == CUSTOMER)
    )
    dc = await session.scalar(
        select(Location).where(Location.tenant_id == T, Location.name == "Oakland DC")
    )
    if customer is None or dc is None:
        return "skipped: run the full seed first (no Bluewater Distribution or Oakland DC)"
    # Additive: what's already there (an earlier run, or things made by hand) is kept.
    w = await session.scalar(
        select(Warehouse).where(Warehouse.tenant_id == T, Warehouse.code == "OAK")
    )
    if w is None:
        w = Warehouse(tenant_id=T, location_id=dc.id, code="OAK", count_every_days=90)
        session.add(w)
        await session.flush()
    codes = [f"A-01-{i:02d}" for i in range(1, 21)] + [f"B-01-{i:02d}" for i in range(1, 11)]
    bins = {
        b.code: b
        for b in await session.scalars(
            select(Bin).where(Bin.warehouse_id == w.id, Bin.code.in_(codes))
        )
    }
    for c in codes:
        if c not in bins:
            bins[c] = Bin(tenant_id=T, warehouse_id=w.id, code=c, zone=c[0])
            session.add(bins[c])
    await session.flush()

    units = added = 0
    for sku, name, barcode, weight, value, low, bin_code, qty in PRODUCTS:
        p = await session.scalar(
            select(Product).where(
                Product.tenant_id == T, Product.customer_id == customer.id, Product.sku == sku
            )
        )
        if p is None:
            p = Product(
                tenant_id=T,
                customer_id=customer.id,
                sku=sku,
                name=name,
                barcode=barcode,
                weight_lb=Decimal(weight),
                unit_value=Decimal(value),
                low_stock_at=low,
                origin_country="US",
            )
            session.add(p)
            await session.flush()
            added += 1
        has_stock = await session.scalar(
            select(StockLevel.id).where(StockLevel.product_id == p.id, StockLevel.quantity > 0)
        )
        if has_stock is None:
            await stock.move(
                session, T, p, bins[bin_code], qty, MovementKind.RECEIVE, reference="Opening stock"
            )
            units += qty

    for sku, name, parts in KITS:
        kit = await session.scalar(
            select(Product).where(
                Product.tenant_id == T, Product.customer_id == customer.id, Product.sku == sku
            )
        )
        if kit is None:
            kit = Product(tenant_id=T, customer_id=customer.id, sku=sku, name=name)
            session.add(kit)
            await session.flush()
            by_sku = {
                p.sku: p.id
                for p in await session.scalars(
                    select(Product).where(
                        Product.tenant_id == T,
                        Product.customer_id == customer.id,
                        Product.sku.in_([s for s, _ in parts]),
                    )
                )
            }
            await stock.set_components(
                session, T, kit, [(by_sku[s], q) for s, q in parts if s in by_sku]
            )
            added += 1

    store = await session.scalar(
        select(SalesChannel).where(
            SalesChannel.tenant_id == T, SalesChannel.address == DEMO_STORE_ADDRESS
        )
    )
    new_store = store is None
    if store is None:
        store = SalesChannel(
            tenant_id=T,
            platform=Platform.WOOCOMMERCE,
            address=DEMO_STORE_ADDRESS,
            name="Bluewater Shop",
            credentials_enc=seal_json({"consumer_key": "demo", "consumer_secret": "demo"}, PURPOSE),
            customer_id=customer.id,
            origin_name="Bluewater Distribution · Oakland DC",
            origin_line1=dc.line1,
            origin_city=dc.city,
            origin_region=dc.region,
            origin_postal_code=dc.postal_code,
            origin_phone="(510) 555-0170",
            notify_customer=True,
            sync_stock=True,
            last_synced_at=utcnow(),
        )
        session.add(store)
        await session.flush()
    weights = {sku: Decimal(weight) for sku, _, _, weight, *_ in PRODUCTS}
    weights["SET-4"] = Decimal("3.5")
    have = set(
        await session.scalars(
            select(ChannelOrder.external_id).where(ChannelOrder.store_id == store.id)
        )
    )
    now = utcnow()
    new_orders = 0
    for i, (number, buyer, line1, city, postal, days, lines) in enumerate(ORDERS):
        external_id = str(5000 + int(number.lstrip("#")) - 1041)
        if external_id in have:
            continue  # already there (and maybe shipped since)
        new_orders += 1
        items = [
            {
                "title": title,
                "sku": sku,
                "quantity": qty,
                "unit_price": price,
                "weight_lb": str(weights.get(sku, Decimal("0.1"))),
                "hs_code": "",
                "origin_country": "US",
            }
            for sku, title, qty, price in lines
        ]
        session.add(
            ChannelOrder(
                tenant_id=T,
                store_id=store.id,
                external_id=external_id,
                number=number,
                placed_at=now - timedelta(days=days, hours=2 + i),
                email=f"{buyer.split()[0].lower()}@buyer.example",
                ship_name=buyer,
                ship_line1=line1,
                ship_city=city,
                ship_region="CA",
                ship_postal_code=postal,
                ship_country="US",
                ship_phone="(510) 555-01" + f"{50 + i:02d}",
                total_amount=sum((Decimal(p) * q for _, _, q, p in lines), Decimal(0)),
                currency="USD",
                weight_lb=sum(
                    (weights.get(s, Decimal("0.1")) * q for s, _, q, _ in lines), Decimal(0)
                ),
                items=items,
                status=OrderStatus.OPEN,
            )
        )
    await session.commit()
    return (
        f"warehouse OAK ({len(codes)} bins), {added} products added ({units} units of opening "
        f"stock), store Bluewater Shop {'created' if new_store else 'kept'}, "
        f"{new_orders} orders added"
    )
