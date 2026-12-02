"""Warehouse: bins and products (3PL: per customer), the stock ledger, pick and pack from a
real store order, cycle counts, and stock sync to the store (a fake WooCommerce)."""

import httpx
import pytest
from httpx import AsyncClient

from app.modules.orders import service as orders_service
from app.modules.warehouse.sync import sync_due
from tests.test_labels import buy, cheapest_test_quote
from tests.test_sales_channels import WOO, FakeWoo, channel


@pytest.fixture
def woo(monkeypatch) -> FakeWoo:
    f = FakeWoo()
    monkeypatch.setattr(
        orders_service, "HTTP", httpx.AsyncClient(transport=httpx.MockTransport(f.handler))
    )
    return f


async def warehouse(client: AsyncClient, code: str = "OAK") -> dict:
    company = await client.post(
        "/v1/company/locations",
        json={
            "name": f"{code} DC",
            "kind": "dc",
            "line1": "1450 Maritime St",
            "city": "Oakland",
            "region": "CA",
            "postal_code": "94607",
        },
    )
    assert company.status_code == 201, company.text
    loc = next(x for x in company.json()["locations"] if x["name"] == f"{code} DC")
    w = await client.post("/v1/warehouses", json={"location_id": loc["id"], "code": code})
    assert w.status_code == 201, w.text
    bins = await client.post(
        f"/v1/warehouses/{w.json()['id']}/bins", json={"prefix": "A-01-", "start": 1, "end": 3}
    )
    assert [b["code"] for b in bins.json()] == ["A-01-01", "A-01-02", "A-01-03"]
    return {**w.json(), "bins": {b["code"]: b["id"] for b in bins.json()}}


async def product(client: AsyncClient, customer_id: str, sku: str = "MUG-1", **extra) -> dict:
    r = await client.post(
        "/v1/products",
        json={
            "customer_id": customer_id,
            "sku": sku,
            "name": "Ceramic mug",
            "barcode": "0012345678905",
            "weight_lb": "1",
            **extra,
        },
    )
    assert r.status_code == 201, r.text
    return r.json()


async def receive(client: AsyncClient, pid: str, bin_id: str, qty: int, ref: str = "PO-1") -> None:
    r = await client.post(
        "/v1/inventory/receive",
        json={"reference": ref, "lines": [{"product_id": pid, "bin_id": bin_id, "quantity": qty}]},
    )
    assert r.status_code == 200, r.text


async def get(client: AsyncClient, pid: str) -> dict:
    return (await client.get(f"/v1/products/{pid}")).json()


# ---------------------------------------------------------------- stock and the ledger


async def test_receive_adjust_transfer_and_the_ledger(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    p = await product(client, customer_id, low_stock_at=3)
    a1, a2 = w["bins"]["A-01-01"], w["bins"]["A-01-02"]
    await receive(client, p["id"], a1, 10)

    no_reason = await client.post(
        "/v1/inventory/adjust",
        json={"product_id": p["id"], "bin_id": a1, "quantity": -2, "reason": ""},
    )
    assert no_reason.status_code == 422
    adj = await client.post(
        "/v1/inventory/adjust",
        json={"product_id": p["id"], "bin_id": a1, "quantity": -2, "reason": "Damaged in handling"},
    )
    assert adj.status_code == 200 and adj.json()["balance_after"] == 8
    too_many = await client.post(
        "/v1/inventory/adjust",
        json={"product_id": p["id"], "bin_id": a1, "quantity": -9, "reason": "Lost"},
    )
    assert too_many.status_code == 400 and "Only 8" in too_many.json()["error"]["message"]

    moved = await client.post(
        "/v1/inventory/transfer",
        json={"product_id": p["id"], "from_bin_id": a1, "to_bin_id": a2, "quantity": 6},
    )
    assert moved.status_code == 200, moved.text
    stock = await get(client, p["id"])
    assert (stock["on_hand"], stock["available"], stock["low_stock"]) == (8, 8, False)
    assert [(b["bin_code"], b["quantity"]) for b in stock["bins"]] == [
        ("A-01-01", 2),
        ("A-01-02", 6),
    ]

    ledger = (await client.get("/v1/inventory/movements", params={"product_id": p["id"]})).json()
    assert [(m["kind"], m["quantity"]) for m in reversed(ledger["items"])] == [
        ("receive", 10),
        ("adjust", -2),
        ("transfer", -6),
        ("transfer", 6),
    ]
    assert ledger["items"][-1]["reference"] == "PO-1" and ledger["items"][-1]["created_by_name"]

    summary = (await client.get("/v1/inventory/summary")).json()
    assert summary["units_on_hand"] == 8 and summary["warehouses"] == 1 and summary["bins_due"] == 3


async def test_products_belong_to_one_customer(
    client: AsyncClient, other_client: AsyncClient, customer_id: str
):
    other = (
        await client.post("/v1/customers", json={"name": "Other Retail", "tier": "smb"})
    ).json()
    await product(client, customer_id, sku="SAME")
    await product(client, other["id"], sku="SAME")  # two customers can use one SKU
    dup = await client.post(
        "/v1/products", json={"customer_id": customer_id, "sku": "SAME", "name": "x"}
    )
    assert dup.status_code == 409
    mine = (await client.get("/v1/products", params={"customer_id": customer_id})).json()
    assert [p["sku"] for p in mine["items"]] == ["SAME"] and mine["total"] == 1
    # Another company sees none of it.
    assert (await other_client.get("/v1/products")).json()["total"] == 0


# ---------------------------------------------------------------- pick and pack


async def test_store_order_picked_packed_and_labelled(
    client: AsyncClient, customer_id: str, woo: FakeWoo
):
    w = await warehouse(client)
    p = await product(client, customer_id)  # the store sells MUG-1
    await receive(client, p["id"], w["bins"]["A-01-02"], 1)
    await receive(client, p["id"], w["bins"]["A-01-01"], 4)
    made = await client.post(
        "/v1/sales-channels",
        json=channel(
            customer_id,
            "woocommerce",
            WOO,
            {"consumer_key": "ck_good", "consumer_secret": "cs_good"},
        ),
    )
    assert made.status_code == 201, made.text
    orders = {
        o["number"]: o
        for o in (await client.get("/v1/orders", params={"status": "open"})).json()["items"]
    }
    # Two open orders, two mugs each: 4 of the 5 are sold.
    stock = await get(client, p["id"])
    assert (stock["on_hand"], stock["reserved"], stock["available"]) == (5, 4, 1)

    pl = await client.post(
        "/v1/pick-lists", json={"order_id": orders["#101"]["id"], "warehouse_id": w["id"]}
    )
    assert pl.status_code == 201, pl.text
    pick = pl.json()
    assert [(ln["bin_code"], ln["quantity"]) for ln in pick["lines"]] == [("A-01-01", 2)]
    assert pick["order_number"] == "#101" and pick["suggested_weight_lb"] == "2.000"
    again = await client.post(
        "/v1/pick-lists", json={"order_id": orders["#101"]["id"], "warehouse_id": w["id"]}
    )
    assert again.status_code == 409
    # The second order can't take the stock promised to the first: it gets what's left.
    pl2 = await client.post(
        "/v1/pick-lists", json={"order_id": orders["#102"]["id"], "warehouse_id": w["id"]}
    )
    assert [(ln["bin_code"], ln["quantity"]) for ln in pl2.json()["lines"]] == [("A-01-01", 2)]

    wrong = await client.post(f"/v1/pick-lists/{pick['id']}/scan", json={"code": "nope"})
    assert wrong.status_code == 400
    early = await client.post(f"/v1/pick-lists/{pick['id']}/complete")
    assert early.status_code == 400 and "Still to pick" in early.text
    s1 = await client.post(f"/v1/pick-lists/{pick['id']}/scan", json={"code": "0012345678905"})
    assert s1.json()["picked"] == 1 and s1.json()["done"] is False
    s2 = await client.post(f"/v1/pick-lists/{pick['id']}/scan", json={"code": "MUG-1"})
    assert s2.json()["done"] is True and s2.json()["pick_list"]["status"] == "picking"
    extra = await client.post(f"/v1/pick-lists/{pick['id']}/scan", json={"code": "MUG-1"})
    assert extra.status_code == 400 and "already picked" in extra.text

    done = await client.post(f"/v1/pick-lists/{pick['id']}/complete")
    assert done.json()["status"] == "picked" and done.json()["picked_by_name"]
    stock = await get(client, p["id"])
    assert (stock["on_hand"], stock["reserved"], stock["available"]) == (3, 2, 1)

    packed = await client.post(
        f"/v1/pick-lists/{pick['id']}/pack",
        json={"weight_lb": 3, "length_in": 10, "width_in": 8, "height_in": 6},
    )
    assert packed.status_code == 200, packed.text
    sid = packed.json()["shipment_id"]
    shipment = (await client.get(f"/v1/shipments/{sid}")).json()
    assert shipment["weight_lb"] == 3 and shipment["customer_reference"] == "WooCommerce #101"
    label = await buy(client, sid, await cheapest_test_quote(client, sid))
    assert label.status_code == 200
    assert woo.status_updates == [(101, "completed")]  # tracking went back to the store

    # Cancelling the other list releases its stock; a picked one would go back to its bins.
    cancelled = await client.post(f"/v1/pick-lists/{pl2.json()['id']}/cancel")
    assert cancelled.json()["status"] == "cancelled"
    assert (await client.post(f"/v1/pick-lists/{pick['id']}/cancel")).status_code == 400  # packed


async def test_pick_lists_refuse_unknown_skus_and_short_stock(
    client: AsyncClient, customer_id: str, woo: FakeWoo
):
    w = await warehouse(client)
    await client.post(
        "/v1/sales-channels",
        json=channel(
            customer_id,
            "woocommerce",
            WOO,
            {"consumer_key": "ck_good", "consumer_secret": "cs_good"},
        ),
    )
    order = (await client.get("/v1/orders", params={"status": "open"})).json()["items"][0]
    unknown = await client.post(
        "/v1/pick-lists", json={"order_id": order["id"], "warehouse_id": w["id"]}
    )
    assert unknown.status_code == 400 and "MUG-1" in unknown.text
    p = await product(client, customer_id)
    await receive(client, p["id"], w["bins"]["A-01-01"], 1)
    short = await client.post(
        "/v1/pick-lists", json={"order_id": order["id"], "warehouse_id": w["id"]}
    )
    assert short.status_code == 400 and "need 2, 1 free" in short.text


async def test_cancelling_a_picked_list_puts_stock_back(
    client: AsyncClient, customer_id: str, woo: FakeWoo
):
    w = await warehouse(client)
    p = await product(client, customer_id)
    await receive(client, p["id"], w["bins"]["A-01-01"], 5)
    await client.post(
        "/v1/sales-channels",
        json=channel(
            customer_id,
            "woocommerce",
            WOO,
            {"consumer_key": "ck_good", "consumer_secret": "cs_good"},
        ),
    )
    order = (await client.get("/v1/orders", params={"status": "open"})).json()["items"][0]
    pick = (
        await client.post("/v1/pick-lists", json={"order_id": order["id"], "warehouse_id": w["id"]})
    ).json()
    line = pick["lines"][0]
    await client.put(f"/v1/pick-lists/{pick['id']}/lines/{line['id']}", json={"picked": 2})
    await client.post(f"/v1/pick-lists/{pick['id']}/complete")
    assert (await get(client, p["id"]))["on_hand"] == 3
    await client.post(f"/v1/pick-lists/{pick['id']}/cancel")
    assert (await get(client, p["id"]))["on_hand"] == 5
    kinds = [m["kind"] for m in (await client.get("/v1/inventory/movements")).json()["items"]]
    assert kinds[:2] == ["unpick", "pick"]


# ---------------------------------------------------------------- cycle counts


async def test_cycle_count_is_blind_and_posts_differences(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    mug = await product(client, customer_id)
    bowl = await product(client, customer_id, sku="BOWL-1", barcode="0098765432109")
    await receive(client, mug["id"], w["bins"]["A-01-01"], 10)
    due = (await client.get("/v1/cycle-counts/due", params={"warehouse_id": w["id"]})).json()
    assert len(due) == 3

    c = (await client.post("/v1/cycle-counts", json={"warehouse_id": w["id"]})).json()
    assert len(c["bins"]) == 3 and [ln["sku"] for ln in c["lines"]] == ["MUG-1"]
    assert c["lines"][0]["expected"] is None  # blind while open
    again = await client.post("/v1/cycle-counts", json={"warehouse_id": w["id"]})
    assert again.status_code == 400  # the bins are already being counted

    unfinished = await client.post(f"/v1/cycle-counts/{c['id']}/complete")
    assert unfinished.status_code == 400 and "Not counted yet" in unfinished.text
    await client.post(
        f"/v1/cycle-counts/{c['id']}/lines",
        json={
            "bin_id": w["bins"]["A-01-01"],
            "product_id": mug["id"],
            "counted": 9,
            "reason": "Broken",
        },
    )
    # Something found where nothing was expected, identified by scanning its barcode.
    found = await client.post(
        f"/v1/cycle-counts/{c['id']}/lines",
        json={"bin_id": w["bins"]["A-01-03"], "code": "0098765432109", "counted": 2},
    )
    assert found.status_code == 200 and found.json()["lines_counted"] == 2
    done = await client.post(f"/v1/cycle-counts/{c['id']}/complete")
    assert done.status_code == 200, done.text
    assert (done.json()["differences"], done.json()["units_off"]) == (2, 3)
    lines = {ln["sku"]: ln for ln in done.json()["count"]["lines"]}
    assert (lines["MUG-1"]["expected"], lines["MUG-1"]["difference"]) == (10, -1)

    assert (await get(client, mug["id"]))["on_hand"] == 9
    assert (await get(client, bowl["id"]))["on_hand"] == 2
    counted = (await client.get("/v1/inventory/movements", params={"kind": "count"})).json()[
        "items"
    ]
    assert {m["reason"] for m in counted} == {"Broken", "Cycle count"}
    assert (await client.get("/v1/cycle-counts/due", params={"warehouse_id": w["id"]})).json() == []
    summary = (await client.get("/v1/inventory/summary")).json()
    assert summary["count_accuracy"] == 0.0 and summary["lines_counted"] == 2


# ---------------------------------------------------------------- stock sync


async def test_stock_sync_tells_the_store_what_it_can_sell(
    client: AsyncClient, customer_id: str, woo: FakeWoo
):
    w = await warehouse(client)
    mug = await product(client, customer_id)  # MUG-1: a simple product in the store
    blue = await product(client, customer_id, sku="MUG-1-BLUE", barcode="")  # a variation there
    await product(client, customer_id, sku="NOT-SOLD-ONLINE", barcode="")
    await receive(client, mug["id"], w["bins"]["A-01-01"], 10)
    await receive(client, blue["id"], w["bins"]["A-01-02"], 3)
    store = (
        await client.post(
            "/v1/sales-channels",
            json=channel(
                customer_id,
                "woocommerce",
                WOO,
                {"consumer_key": "ck_good", "consumer_secret": "cs_good"},
            ),
        )
    ).json()
    assert store["sync_stock"] is False
    off = await client.post(f"/v1/sales-channels/{store['id']}/stock/sync")
    assert off.status_code == 400

    on = await client.patch(f"/v1/sales-channels/{store['id']}/stock", json={"sync_stock": True})
    assert on.json()["sync_stock"] is True
    r = (await client.post(f"/v1/sales-channels/{store['id']}/stock/sync")).json()
    assert (r["sent"], r["not_in_store"], r["failed"]) == (2, 1, 0)
    # 10 mugs minus 4 sold on the two open orders; the blue one is a variation under product 11.
    assert sorted(woo.stock_updates) == [
        ("/products/11", {"manage_stock": True, "stock_quantity": 6}),
        ("/products/11/variations/31", {"manage_stock": True, "stock_quantity": 3}),
    ]
    page = (await client.get(f"/v1/sales-channels/{store['id']}/stock")).json()
    by_sku = {x["sku"]: x for x in page["products"]}
    assert by_sku["MUG-1"]["sent"] == 6 and by_sku["NOT-SOLD-ONLINE"]["error"].startswith(
        "No WooCommerce"
    )

    # The worker only sends what changed since.
    woo.stock_updates.clear()
    await client.post(
        "/v1/inventory/adjust",
        json={
            "product_id": mug["id"],
            "bin_id": w["bins"]["A-01-01"],
            "quantity": -1,
            "reason": "Damaged",
        },
    )
    import uuid

    from app.core.db import open_tenant_session, tenant_db_name

    tenant_id = (await client.get("/v1/auth/me")).json()["organization"]["id"]
    async with open_tenant_session(tenant_db_name(uuid.UUID(tenant_id))) as session:
        await sync_due(session)
    assert woo.stock_updates == [("/products/11", {"manage_stock": True, "stock_quantity": 5})]
