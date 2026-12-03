"""The demo store seed: warehouse, products with stock, a store and open orders, re-runnable;
and the built-in demo store client that answers for it where demo sign-in is on."""

import uuid

from httpx import AsyncClient

from app.core.config import get_settings
from app.core.db import open_tenant_session, tenant_db_name
from app.modules.identity.demo import DEMO_STORE_ADDRESS
from app.modules.orders.channels import DemoStoreClient, make_client
from app.modules.orders.models import Platform
from app.scripts import seed_store
from tests.test_labels import buy, cheapest_test_quote


async def _seed(client: AsyncClient, monkeypatch) -> None:
    tid = uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])
    monkeypatch.setattr(seed_store, "T", tid)
    async with open_tenant_session(tenant_db_name(tid)) as session:
        await seed_store.seed_store_demo(session)


async def test_seeded_store_orders_and_stock(client: AsyncClient, monkeypatch):
    c = await client.post("/v1/customers", json={"name": "Bluewater Distribution"})
    assert c.status_code == 201, c.text
    loc = await client.post(
        "/v1/company/locations",
        json={
            "name": "Oakland DC",
            "kind": "dc",
            "line1": "1450 Maritime St",
            "city": "Oakland",
            "region": "CA",
            "postal_code": "94607",
        },
    )
    assert loc.status_code == 201, loc.text
    mine = await client.post(
        "/v1/products", json={"customer_id": c.json()["id"], "sku": "KEEP-1", "name": "Hand-made"}
    )
    assert mine.status_code == 201
    await _seed(client, monkeypatch)
    await _seed(client, monkeypatch)  # running it again adds nothing twice

    # A product made by hand stays; the full seed's clear-out is separate.
    orders = (await client.get("/v1/orders", params={"status": "open"})).json()["items"]
    assert sorted(o["number"] for o in orders) == [f"#104{i}" for i in range(1, 8)]
    products = {p["sku"]: p for p in (await client.get("/v1/products")).json()["items"]}
    assert set(products) == {"MUG-1", "TMB-20", "PLT-10", "BWL-6", "NPK-4", "SET-4", "KEEP-1"}
    kit = products["SET-4"]
    assert kit["is_kit"] and [c["sku"] for c in kit["components"]] == ["BWL-6", "MUG-1", "PLT-10"]
    mug = products["MUG-1"]
    assert (mug["on_hand"], mug["reserved"], mug["available"]) == (40, 4, 36)  # #1047's kit too
    assert products["BWL-6"]["low_stock"] is True
    assert products["NPK-4"]["available"] == 0  # 3 on hand, 4 wanted
    stores = (await client.get("/v1/sales-channels")).json()["channels"]
    assert [s["address"] for s in stores] == [DEMO_STORE_ADDRESS]

    # A label from the Orders page: tracking goes back to the (demo) store, stock comes off.
    first = next(o for o in orders if o["number"] == "#1041")
    made = await client.post(f"/v1/orders/{first['id']}/shipment", json={})
    assert made.status_code == 201, made.text
    sid = made.json()["shipment_id"]
    label = await buy(client, sid, await cheapest_test_quote(client, sid))
    assert label.status_code == 200, label.text
    after = next(
        o for o in (await client.get("/v1/orders")).json()["items"] if o["id"] == first["id"]
    )
    assert after["fulfillment_status"] == "sent"
    mug = next(p for p in (await client.get("/v1/products")).json()["items"] if p["sku"] == "MUG-1")
    assert (mug["on_hand"], mug["reserved"]) == (38, 2)


async def test_seed_needs_the_demo_customer(client: AsyncClient, monkeypatch):
    tid = uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])
    monkeypatch.setattr(seed_store, "T", tid)
    async with open_tenant_session(tenant_db_name(tid)) as session:
        assert (await seed_store.seed_store_demo(session)).startswith("skipped")


async def test_demo_store_client_only_for_its_address_in_demo_mode(monkeypatch):
    creds = {"consumer_key": "k", "consumer_secret": "s"}
    demo = make_client(Platform.WOOCOMMERCE, DEMO_STORE_ADDRESS, creds, None)
    assert isinstance(demo, DemoStoreClient)
    assert await demo.open_orders() == ([], False)  # never closes the seeded orders
    assert (await demo.fulfill("5000", "ups", "1Z", True)).startswith("demo-")
    other = make_client(Platform.WOOCOMMERCE, "https://shop.example.com", creds, None)
    assert not isinstance(other, DemoStoreClient)
    monkeypatch.setenv("DEMO_LOGIN_ENABLED", "false")
    get_settings.cache_clear()
    try:
        real = make_client(Platform.WOOCOMMERCE, DEMO_STORE_ADDRESS, creds, None)
        assert not isinstance(real, DemoStoreClient)
    finally:
        get_settings.cache_clear()


async def test_demo_credit_is_added_once(client: AsyncClient, monkeypatch):
    tid = uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])
    monkeypatch.setattr(seed_store, "T", tid)
    async with open_tenant_session(tenant_db_name(tid)) as session:
        first = await seed_store.seed_demo_credit(session)
        again = await seed_store.seed_demo_credit(session)
    assert first.startswith("demo credit $25.00 added") and again.startswith("demo credit already")
    w = (await client.get("/v1/billing/wallet")).json()
    assert w["balance"] == "25.00"
    demo = [e for e in w["entries"] if e["kind"] == "adjustment"]
    assert len(demo) == 1 and "not paid" in demo[0]["description"]
