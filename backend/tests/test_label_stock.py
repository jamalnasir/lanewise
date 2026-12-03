"""Store orders shipped without a finished pick list: buying the label takes the units off the
shelves (once), voiding it puts them back, an unfinished pick list's bins are used and the list
closed, one warehouse with everything is preferred, and a shortfall never blocks the label."""

import pytest
from httpx import AsyncClient

from tests.test_labels import buy, cheapest_test_quote
from tests.test_sales_channels import WOO, channel, open_orders
from tests.test_warehouse import get, product, receive, warehouse, woo  # noqa: F401  (fixture)

pytestmark = pytest.mark.usefixtures("woo")


async def _store(client: AsyncClient, customer_id: str) -> dict[str, dict]:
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
    return await open_orders(client)


def _mugs(order: dict) -> int:
    return sum(i["quantity"] for i in order["items"] if i["sku"] == "MUG-1")


async def _label(client: AsyncClient, order_id: str) -> str:
    made = await client.post(f"/v1/orders/{order_id}/shipment", json={})
    assert made.status_code == 201, made.text
    sid = made.json()["shipment_id"]
    r = await buy(client, sid, await cheapest_test_quote(client, sid))
    assert r.status_code == 200, r.text
    return sid


async def _ledger(client: AsyncClient, pid: str) -> list[tuple]:
    items = (await client.get("/v1/inventory/movements", params={"product_id": pid})).json()[
        "items"
    ]
    return [(m["kind"], m["quantity"], m["bin_code"], m["reason"]) for m in reversed(items)]


async def test_direct_label_takes_stock_and_void_puts_it_back(
    client: AsyncClient, customer_id: str
):
    w = await warehouse(client)
    p = await product(client, customer_id)
    await receive(client, p["id"], w["bins"]["A-01-01"], 1)
    await receive(client, p["id"], w["bins"]["A-01-02"], 5)
    orders = await _store(client, customer_id)
    first = orders["#101"]
    need = _mugs(first)
    before = await get(client, p["id"])
    assert before["on_hand"] == 6

    sid = await _label(client, first["id"])
    after = await get(client, p["id"])
    assert after["on_hand"] == 6 - need
    assert after["reserved"] == before["reserved"] - need  # the order isn't open any more
    taken = [m for m in await _ledger(client, p["id"]) if m[0] == "pick"]
    assert sum(-m[1] for m in taken) == need and taken[0][2] == "A-01-01"  # bins in order
    assert all(m[3] == "Label bought without picking" for m in taken)
    audit = (await client.get("/v1/audit")).text
    assert "Took an order" in audit

    voided = await client.post(f"/v1/shipments/{sid}/label/void")
    assert voided.status_code == 200, voided.text
    back = await get(client, p["id"])
    assert (back["on_hand"], back["reserved"]) == (6, before["reserved"])
    assert [b["quantity"] for b in back["bins"]] == [1, 5]  # into the same bins

    # Buying again takes it again (once).
    again = await buy(client, sid, await cheapest_test_quote(client, sid))
    assert again.status_code == 200, again.text
    assert (await get(client, p["id"]))["on_hand"] == 6 - need


async def test_unfinished_pick_list_is_used_and_closed(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    p = await product(client, customer_id)
    await receive(client, p["id"], w["bins"]["A-01-03"], 4)
    await receive(client, p["id"], w["bins"]["A-01-01"], 4)
    orders = await _store(client, customer_id)
    first = orders["#101"]
    pl = await client.post(
        "/v1/pick-lists", json={"order_id": first["id"], "warehouse_id": w["id"]}
    )
    assert pl.status_code == 201, pl.text
    bins = {ln["bin_code"] for ln in pl.json()["lines"]}

    await _label(client, first["id"])
    closed = (await client.get(f"/v1/pick-lists/{pl.json()['id']}")).json()
    assert closed["status"] == "cancelled"
    taken = [m for m in await _ledger(client, p["id"]) if m[0] == "pick"]
    assert {m[2] for m in taken} == bins
    assert (await get(client, p["id"]))["on_hand"] == 8 - _mugs(first)


async def test_picked_orders_are_not_taken_twice(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    p = await product(client, customer_id)
    await receive(client, p["id"], w["bins"]["A-01-01"], 10)
    orders = await _store(client, customer_id)
    first = orders["#101"]
    pl = (
        await client.post("/v1/pick-lists", json={"order_id": first["id"], "warehouse_id": w["id"]})
    ).json()
    for ln in pl["lines"]:
        await client.put(
            f"/v1/pick-lists/{pl['id']}/lines/{ln['id']}", json={"picked": ln["quantity"]}
        )
    done = await client.post(f"/v1/pick-lists/{pl['id']}/complete")
    assert done.status_code == 200, done.text
    assert (await get(client, p["id"]))["on_hand"] == 10 - _mugs(first)
    await _label(client, first["id"])  # from the Orders page, after picking
    assert (await get(client, p["id"]))["on_hand"] == 10 - _mugs(first)


async def test_one_warehouse_with_everything_is_preferred(client: AsyncClient, customer_id: str):
    oak = await warehouse(client, "OAK")
    sac = await warehouse(client, "SAC")
    p = await product(client, customer_id)
    orders = await _store(client, customer_id)
    first = orders["#101"]
    need = _mugs(first)
    await receive(client, p["id"], oak["bins"]["A-01-01"], need - 1)  # not enough here
    await receive(client, p["id"], sac["bins"]["A-01-02"], need)
    await _label(client, first["id"])
    stock = await get(client, p["id"])
    assert [(b["warehouse_code"], b["quantity"]) for b in stock["bins"]] == [("OAK", need - 1)]


async def test_short_stock_never_blocks_the_label(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    p = await product(client, customer_id)
    await receive(client, p["id"], w["bins"]["A-01-01"], 1)
    orders = await _store(client, customer_id)
    first = orders["#101"]
    assert _mugs(first) > 1
    sid = await _label(client, first["id"])
    assert (await client.get(f"/v1/shipments/{sid}")).json()["tracking_number"]
    assert (await get(client, p["id"]))["on_hand"] == 0
    audit = (await client.get("/v1/audit")).text
    assert "stock missing" in audit


async def test_customers_without_stored_products_are_left_alone(
    client: AsyncClient, customer_id: str
):
    orders = await _store(client, customer_id)
    sid = await _label(client, orders["#101"]["id"])
    assert (await client.get(f"/v1/shipments/{sid}")).json()["tracking_number"]
    assert (await client.get("/v1/inventory/movements")).json()["items"] == []


async def test_a_shortfall_is_an_exception_until_resolved_or_voided(
    client: AsyncClient, customer_id: str
):
    w = await warehouse(client)
    p = await product(client, customer_id)
    await receive(client, p["id"], w["bins"]["A-01-01"], 1)
    orders = await _store(client, customer_id)
    first = orders["#101"]
    sid = await _label(client, first["id"])

    logged = (await client.get("/v1/exceptions/reported", params={"shipment_id": sid})).json()
    (r,) = logged
    assert (r["type"], r["severity"], r["reported_by"]) == ("shortage", "high", "Warehouse")
    assert f"{_mugs(first) - 1} × MUG-1" in r["description"] and first["number"] in r["description"]
    feed = (await client.get("/v1/exceptions")).json()["items"]
    assert any(x["kind"] == "reported" and x["reported_id"] == r["id"] for x in feed)
    order = next(
        o for o in (await client.get("/v1/orders")).json()["items"] if o["id"] == first["id"]
    )
    assert "MUG-1" in order["stock_short"]

    # Voiding the label puts the stock back and closes the shortage.
    await client.post(f"/v1/shipments/{sid}/label/void")
    assert (await client.get("/v1/exceptions/reported", params={"shipment_id": sid})).json() == []
    closed = (
        await client.get("/v1/exceptions/reported", params={"shipment_id": sid, "status": "all"})
    ).json()
    assert closed[0]["status"] == "resolved"
    order = next(
        o for o in (await client.get("/v1/orders")).json()["items"] if o["id"] == first["id"]
    )
    assert order["stock_short"] == ""
