"""Kits (bundles): one store SKU made of other products. No stock of their own; availability is
what the parts can make; store orders reserve the parts; pick lists and labels take the parts."""

import pytest
from httpx import AsyncClient

from tests.test_inbox import _customer
from tests.test_label_stock import _label, _ledger, _store
from tests.test_warehouse import get, product, receive, warehouse, woo  # noqa: F401  (fixture)

pytestmark = pytest.mark.usefixtures("woo")


async def _kit(client: AsyncClient, kit_id: str, parts: list[tuple[str, int]]):
    return await client.put(
        f"/v1/products/{kit_id}/components",
        json={"components": [{"product_id": p, "quantity": q} for p, q in parts]},
    )


async def test_kit_availability_reservations_and_picking(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    cup = await product(client, customer_id, sku="CUP")
    saucer = await product(client, customer_id, sku="SAUCER")
    kit = await product(client, customer_id, sku="MUG-1")  # the SKU the store sells
    await receive(client, cup["id"], w["bins"]["A-01-01"], 5)
    await receive(client, saucer["id"], w["bins"]["A-01-02"], 6)
    made = await _kit(client, kit["id"], [(cup["id"], 1), (saucer["id"], 2)])
    assert made.status_code == 200, made.text
    k = made.json()
    assert k["is_kit"] is True and [(c["sku"], c["quantity"]) for c in k["components"]] == [
        ("CUP", 1),
        ("SAUCER", 2),
    ]
    assert (k["on_hand"], k["available"]) == (3, 3)  # 5 cups, 6 saucers = 3 kits

    orders = await _store(client, customer_id)  # two orders, 2 x MUG-1 each
    cup_s, saucer_s, kit_s = (
        await get(client, cup["id"]),
        await get(client, saucer["id"]),
        await get(client, kit["id"]),
    )
    assert (cup_s["reserved"], saucer_s["reserved"]) == (4, 8)  # the parts are reserved
    assert kit_s["reserved"] == 0 and kit_s["available"] == 0  # 1 cup and no saucers free

    # A kit can't be received or adjusted: its parts are.
    bad = await client.post(
        "/v1/inventory/receive",
        json={
            "reference": "PO",
            "lines": [{"product_id": kit["id"], "bin_id": w["bins"]["A-01-03"], "quantity": 1}],
        },
    )
    assert bad.status_code == 400 and "is a kit" in bad.text

    pl = await client.post(
        "/v1/pick-lists", json={"order_id": orders["#101"]["id"], "warehouse_id": w["id"]}
    )
    assert pl.status_code == 201, pl.text
    assert sorted((ln["sku"], ln["quantity"]) for ln in pl.json()["lines"]) == [
        ("CUP", 2),
        ("SAUCER", 4),
    ]


async def test_a_direct_label_takes_the_parts(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    cup = await product(client, customer_id, sku="CUP")
    saucer = await product(client, customer_id, sku="SAUCER")
    kit = await product(client, customer_id, sku="MUG-1")
    await receive(client, cup["id"], w["bins"]["A-01-01"], 10)
    await receive(client, saucer["id"], w["bins"]["A-01-02"], 3)
    await _kit(client, kit["id"], [(cup["id"], 1), (saucer["id"], 2)])
    orders = await _store(client, customer_id)
    sid = await _label(client, orders["#101"]["id"])  # 2 kits = 2 cups + 4 saucers; 3 saucers
    assert (await get(client, cup["id"]))["on_hand"] == 8
    assert (await get(client, saucer["id"]))["on_hand"] == 0
    assert [m[1] for m in await _ledger(client, saucer["id"]) if m[0] == "pick"] == [-3]
    logged = (await client.get("/v1/exceptions/reported", params={"shipment_id": sid})).json()
    assert "1 × SAUCER" in logged[0]["description"]


async def test_kit_rules(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    cup = await product(client, customer_id, sku="CUP")
    saucer = await product(client, customer_id, sku="SAUCER")
    kit = await product(client, customer_id, sku="SET-1")
    stocked = await product(client, customer_id, sku="STOCKED")
    await receive(client, stocked["id"], w["bins"]["A-01-01"], 1)
    other = await _customer(client)
    theirs = await product(client, other["id"], sku="THEIRS")

    has_stock = await _kit(client, stocked["id"], [(cup["id"], 1)])
    assert has_stock.status_code == 400 and "has stock" in has_stock.text
    foreign = await _kit(client, kit["id"], [(theirs["id"], 1)])
    assert foreign.status_code == 400 and "another customer" in foreign.text
    itself = await _kit(client, kit["id"], [(kit["id"], 1)])
    assert itself.status_code == 400
    assert (await _kit(client, kit["id"], [(cup["id"], 1)])).status_code == 200
    nested = await _kit(client, saucer["id"], [(kit["id"], 1)])
    assert nested.status_code == 400 and "nested" in nested.text
    part_as_kit = await _kit(client, cup["id"], [(saucer["id"], 1)])
    assert part_as_kit.status_code == 400 and "part of another kit" in part_as_kit.text
    plain = await _kit(client, kit["id"], [])
    assert plain.json()["is_kit"] is False and plain.json()["components"] == []
    no_parts = await get(client, kit["id"])
    assert no_parts["available"] == 0


async def test_stores_hear_a_kits_new_availability_when_a_part_changes(
    client: AsyncClient,
    customer_id: str,
    woo,  # noqa: F811  (the fake store)
):
    import uuid

    from app.core.db import open_tenant_session, tenant_db_name
    from app.modules.warehouse.sync import sync_due

    w = await warehouse(client)
    cup = await product(client, customer_id, sku="CUP")
    saucer = await product(client, customer_id, sku="SAUCER")
    kit = await product(client, customer_id, sku="MUG-1")  # the SKU the store sells
    await receive(client, cup["id"], w["bins"]["A-01-01"], 5)
    await receive(client, saucer["id"], w["bins"]["A-01-02"], 20)
    await _kit(client, kit["id"], [(cup["id"], 1), (saucer["id"], 2)])
    store = await _store(client, customer_id)  # two open orders: 2 kits each
    channel = (await client.get("/v1/sales-channels")).json()["channels"][0]
    await client.patch(f"/v1/sales-channels/{channel['id']}/stock", json={"sync_stock": True})
    await client.post(f"/v1/sales-channels/{channel['id']}/stock/sync")
    # 1 cup and 12 saucers free once the orders' parts are set aside: 1 kit to sell.
    assert ("/products/11", {"manage_stock": True, "stock_quantity": 1}) in woo.stock_updates
    assert store  # the orders came in

    # Only a part changes (10 more cups): the worker's next sync tells the store about the kit.
    woo.stock_updates.clear()
    await receive(client, cup["id"], w["bins"]["A-01-01"], 10)
    t = uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])
    async with open_tenant_session(tenant_db_name(t)) as session:
        await sync_due(session)
    assert woo.stock_updates == [("/products/11", {"manage_stock": True, "stock_quantity": 6})]
