"""WooCommerce and Magento stores (next to Shopify): connecting, order import, order -> label,
tracking write-back and voids, against fake stores that answer like the real REST APIs."""

import json
from urllib.parse import parse_qs

import httpx
import pytest
from httpx import AsyncClient

from app.modules.orders import service as orders_service
from tests.test_labels import buy, cheapest_test_quote

WOO = "https://shop.example.com"
MAGENTO = "https://magento.example.com"
SHIP_FROM = {
    "name": "Oakland DC",
    "line1": "1450 Maritime St",
    "city": "Oakland",
    "region": "CA",
    "postal_code": "94607",
    "country": "US",
}


# ---------------------------------------------------------------- fake WooCommerce


def woo_order(n: int) -> dict:
    return {
        "id": n,
        "number": str(n),
        "status": "processing",
        "currency": "USD",
        "total": "64.00",
        "date_created_gmt": "2026-12-01T09:30:00",
        "billing": {"email": f"buyer{n}@example.com", "phone": "+1 916 555 0100"},
        "shipping": {
            "first_name": "Maya",
            "last_name": "Chen",
            "company": "",
            "address_1": "500 J St",
            "address_2": "Apt 4",
            "city": "Sacramento",
            "state": "CA",
            "postcode": "95814",
            "country": "US",
            "phone": "",
        },
        "line_items": [
            {"name": "Ceramic mug", "sku": "MUG-1", "quantity": 2, "price": 18, "product_id": 11},
            {"name": "E-book", "sku": "EB-1", "quantity": 1, "price": 9, "product_id": 12},
        ],
    }


class FakeWoo:
    def __init__(self) -> None:
        self.orders = {101: woo_order(101), 102: woo_order(102)}
        self.status_updates: list[tuple[int, str]] = []
        self.notes: list[tuple[int, dict]] = []
        # Stock sync: what the store sells by SKU, and the stock numbers it was sent.
        self.catalog = {
            "MUG-1": {"id": 11, "type": "simple", "parent_id": 0},
            "MUG-1-BLUE": {"id": 31, "type": "variation", "parent_id": 11},
        }
        self.stock_updates: list[tuple[str, dict]] = []

    def handler(self, req: httpx.Request) -> httpx.Response:
        assert str(req.url).startswith(WOO)
        path = req.url.path
        if path == "/wp-json/":
            return httpx.Response(200, json={"name": "Mugs & Co"})
        auth = req.headers.get("authorization", "")
        if auth != httpx.BasicAuth("ck_good", "cs_good")._auth_header:
            return httpx.Response(
                401, json={"code": "woocommerce_rest_authentication_error", "message": "Sorry"}
            )
        q = parse_qs(req.url.query.decode())
        if path == "/wp-json/wc/v3/orders" and req.method == "GET":
            open_ = [o for o in self.orders.values() if o["status"] == q.get("status", [""])[0]]
            return httpx.Response(200, json=open_, headers={"X-WP-TotalPages": "1"})
        if path == "/wp-json/wc/v3/products" and "sku" in q:
            hit = self.catalog.get(q["sku"][0])
            return httpx.Response(200, json=[hit] if hit else [])
        if path.startswith("/wp-json/wc/v3/products/") and req.method == "PUT":
            self.stock_updates.append(
                (path.removeprefix("/wp-json/wc/v3"), json.loads(req.content))
            )
            return httpx.Response(200, json={})
        if path == "/wp-json/wc/v3/products":
            ids = {int(i) for i in q["include"][0].split(",")}
            products = [
                {"id": 11, "weight": "0.45", "virtual": False, "downloadable": False},
                {"id": 12, "weight": "", "virtual": True, "downloadable": True},
            ]
            return httpx.Response(200, json=[p for p in products if p["id"] in ids])
        if path.endswith("/settings/products/woocommerce_weight_unit"):
            return httpx.Response(200, json={"id": "woocommerce_weight_unit", "value": "kg"})
        if path.startswith("/wp-json/wc/v3/orders/"):
            parts = path.split("/")
            oid = int(parts[5])
            if req.method == "PUT":
                status = json.loads(req.content)["status"]
                self.orders[oid]["status"] = status
                self.status_updates.append((oid, status))
                return httpx.Response(200, json=self.orders[oid])
            if parts[-1] == "notes":
                self.notes.append((oid, json.loads(req.content)))
                return httpx.Response(201, json={"id": 900 + len(self.notes)})
        return httpx.Response(404, json={"code": "rest_no_route", "message": "No route"})


# ---------------------------------------------------------------- fake Magento


def magento_order(entity_id: int) -> dict:
    return {
        "entity_id": entity_id,
        "increment_id": f"00000{entity_id}",
        "state": "processing",
        "status": "processing",
        "created_at": "2026-12-01 09:30:00",
        "customer_email": "buyer@example.com",
        "grand_total": 120.5,
        "order_currency_code": "USD",
        "weight": 2,
        "items": [
            {
                "item_id": 1,
                "name": "Trail jacket",
                "sku": "JK-1",
                "qty_ordered": 1,
                "price": 99,
                "weight": 1.5,
                "product_type": "configurable",
            },
            {
                "item_id": 2,
                "parent_item_id": 1,
                "name": "Trail jacket - M",
                "sku": "JK-1-M",
                "qty_ordered": 1,
                "price": 0,
                "weight": 1.5,
            },
            {
                "item_id": 3,
                "name": "Warranty",
                "sku": "WR-1",
                "qty_ordered": 1,
                "price": 21.5,
                "is_virtual": 1,
            },
            {
                "item_id": 4,
                "name": "Socks",
                "sku": "SK-1",
                "qty_ordered": 2,
                "price": 0,
                "weight": 0.25,
            },
        ],
        "billing_address": {"firstname": "Billing", "lastname": "Only", "street": ["1 B St"]},
        "extension_attributes": {
            "shipping_assignments": [
                {
                    "shipping": {
                        "address": {
                            "firstname": "Sam",
                            "lastname": "Ortiz",
                            "company": "Ortiz Outfitters",
                            "street": ["88 Pine St", "Suite 300"],
                            "city": "Portland",
                            "region_code": "OR",
                            "postcode": "97204",
                            "country_id": "US",
                            "telephone": "503-555-0199",
                        }
                    }
                }
            ]
        },
    }


class FakeMagento:
    def __init__(self) -> None:
        self.orders = [magento_order(7)]
        self.shipments: dict[int, dict] = {}  # shipment id -> {order_id, tracks}
        self.ship_calls: list[dict] = []
        self.track_adds: list[dict] = []
        self.deleted_tracks: list[int] = []
        self.emails: list[int] = []
        self.next_id = 500

    def handler(self, req: httpx.Request) -> httpx.Response:
        assert str(req.url).startswith(MAGENTO)
        if req.headers.get("authorization") != "Bearer good-token":
            return httpx.Response(401, json={"message": "The consumer isn't authorized"})
        path, q = req.url.path, parse_qs(req.url.query.decode())
        if path == "/rest/V1/store/storeConfigs":
            return httpx.Response(
                200, json=[{"base_url": "https://magento.example.com/", "weight_unit": "lbs"}]
            )
        if path == "/rest/V1/orders":
            status = q.get("searchCriteria[filterGroups][0][filters][0][value]", [None])[0]
            items = [o for o in self.orders if status in (None, o["status"])]
            return httpx.Response(200, json={"items": items, "total_count": len(items)})
        if path.startswith("/rest/V1/order/") and path.endswith("/ship"):
            oid = int(path.split("/")[4])
            body = json.loads(req.content)
            self.ship_calls.append(body)
            sid = self.next_id
            self.next_id += 1
            tracks = [{**t, "entity_id": self.next_id + i} for i, t in enumerate(body["tracks"])]
            self.next_id += len(tracks)
            self.shipments[sid] = {"order_id": oid, "tracks": tracks}
            return httpx.Response(200, json=str(sid))  # Magento returns the id as a string
        if path == "/rest/V1/shipments":
            oid = int(q["searchCriteria[filterGroups][0][filters][0][value]"][0])
            items = [
                {"entity_id": sid} for sid, s in self.shipments.items() if s["order_id"] == oid
            ]
            return httpx.Response(200, json={"items": items, "total_count": len(items)})
        if path.startswith("/rest/V1/shipment/track/") and req.method == "DELETE":
            tid = int(path.rsplit("/", 1)[1])
            self.deleted_tracks.append(tid)
            for s in self.shipments.values():
                s["tracks"] = [t for t in s["tracks"] if t["entity_id"] != tid]
            return httpx.Response(200, json=True)
        if path == "/rest/V1/shipment/track":
            entity = json.loads(req.content)["entity"]
            self.track_adds.append(entity)
            tid = self.next_id
            self.next_id += 1
            self.shipments[entity["parent_id"]]["tracks"].append({**entity, "entity_id": tid})
            return httpx.Response(200, json={**entity, "entity_id": tid})
        if path.endswith("/emails"):
            self.emails.append(int(path.split("/")[4]))
            return httpx.Response(200, json=True)
        if path.startswith("/rest/V1/shipment/"):
            sid = int(path.rsplit("/", 1)[1])
            return httpx.Response(200, json={"entity_id": sid, **self.shipments[sid]})
        return httpx.Response(404, json={"message": "Request does not match any route."})


# ---------------------------------------------------------------- fixtures


@pytest.fixture
def woo(monkeypatch) -> FakeWoo:
    f = FakeWoo()
    monkeypatch.setattr(
        orders_service, "HTTP", httpx.AsyncClient(transport=httpx.MockTransport(f.handler))
    )
    return f


@pytest.fixture
def magento(monkeypatch) -> FakeMagento:
    f = FakeMagento()
    monkeypatch.setattr(
        orders_service, "HTTP", httpx.AsyncClient(transport=httpx.MockTransport(f.handler))
    )
    return f


def channel(customer_id: str, platform: str, address: str, credentials: dict, **extra) -> dict:
    return {
        "platform": platform,
        "address": address,
        "credentials": credentials,
        "customer_id": customer_id,
        "ship_from": SHIP_FROM,
        **extra,
    }


async def open_orders(client: AsyncClient) -> dict[str, dict]:
    page = (await client.get("/v1/orders", params={"status": "open"})).json()
    return {o["number"]: o for o in page["items"]}


async def ship(client: AsyncClient, order_id: str) -> tuple[str, str]:
    made = await client.post(f"/v1/orders/{order_id}/shipment", json={})
    assert made.status_code == 201, made.text
    sid = made.json()["shipment_id"]
    label = await buy(client, sid, await cheapest_test_quote(client, sid))
    assert label.status_code == 200, label.text
    return sid, label.json()["tracking_number"]


# ---------------------------------------------------------------- WooCommerce


async def test_woocommerce_bad_keys_are_not_saved(client: AsyncClient, customer_id: str, woo):
    bad = channel(
        customer_id,
        "woocommerce",
        "shop.example.com",
        {"consumer_key": "ck_good", "consumer_secret": "wrong"},
    )
    r = await client.post("/v1/sales-channels", json=bad)
    assert r.status_code == 400 and r.json()["error"]["code"] == "store_connection_failed"
    assert "Read/Write" in r.json()["error"]["message"]
    assert (await client.get("/v1/sales-channels")).json()["channels"] == []
    missing = channel(customer_id, "woocommerce", WOO, {"consumer_key": "ck_good"})
    assert (await client.post("/v1/sales-channels", json=missing)).status_code == 422


async def test_woocommerce_orders_import_ship_and_void(client: AsyncClient, customer_id: str, woo):
    body = channel(
        customer_id,
        "woocommerce",
        "Shop.Example.com/",
        {"consumer_key": "ck_good", "consumer_secret": "cs_good", "extra": "dropped"},
    )
    made = await client.post("/v1/sales-channels", json=body)
    assert made.status_code == 201, made.text
    store = made.json()
    assert store["platform"] == "woocommerce" and store["platform_name"] == "WooCommerce"
    assert store["address"] == WOO and store["name"] == "Mugs & Co"
    assert store["open_orders"] == 2 and store["last_error"] == ""

    order = (await open_orders(client))["#101"]
    assert order["store_platform"] == "woocommerce"
    assert [i["title"] for i in order["items"]] == ["Ceramic mug"]  # the e-book isn't shipped
    assert order["weight_lb"] == "1.984"  # 2 x 0.45 kg
    assert (order["ship_name"], order["ship_line1"], order["ship_phone"]) == (
        "Maya Chen",
        "500 J St",
        "+1 916 555 0100",
    )

    sid, tracking = await ship(client, order["id"])
    shipment = (await client.get(f"/v1/shipments/{sid}")).json()
    assert shipment["customer_reference"] == "WooCommerce #101"
    assert woo.status_updates == [(101, "completed")]
    oid, note = woo.notes[0]
    assert oid == 101 and tracking in note["note"] and note["customer_note"] is True
    shipped = (await client.get("/v1/orders", params={"status": "shipped"})).json()["items"]
    assert shipped[0]["fulfillment_status"] == "sent"

    # Voiding puts the WooCommerce order back to processing, with a private note.
    assert (await client.post(f"/v1/shipments/{sid}/label/void")).status_code == 200
    assert woo.status_updates[-1] == (101, "processing")
    assert woo.notes[-1][1]["customer_note"] is False
    assert (await open_orders(client))["#101"]["fulfillment_status"] == ""

    # A completed order disappears from the store's processing list: closed here on sync.
    woo.orders[102]["status"] = "completed"
    synced = await client.post(f"/v1/sales-channels/{store['id']}/sync")
    assert synced.json()["closed"] == 1


async def test_store_addresses_must_be_public_https(
    client: AsyncClient, customer_id: str, monkeypatch
):
    # Outside local development, store addresses must be https and public.
    from types import SimpleNamespace

    from app.modules.webhooks import service as webhooks

    monkeypatch.setattr(webhooks, "get_settings", lambda: SimpleNamespace(app_env="production"))
    creds = {"consumer_key": "a", "consumer_secret": "b"}
    for address in ("http://shop.example.com", "https://10.0.0.5", "https://127.0.0.1:8080"):
        body = channel(customer_id, "woocommerce", address, creds)
        r = await client.post("/v1/sales-channels", json=body)
        assert r.status_code == 422, (address, r.text)


# ---------------------------------------------------------------- Magento


async def test_magento_orders_import_ship_void_and_reship(
    client: AsyncClient, customer_id: str, magento
):
    bad = channel(customer_id, "magento", MAGENTO, {"access_token": "nope"})
    r = await client.post("/v1/sales-channels", json=bad)
    assert r.status_code == 400 and "bearer tokens" in r.json()["error"]["message"]

    made = await client.post(
        "/v1/sales-channels",
        json=channel(customer_id, "magento", MAGENTO, {"access_token": "good-token"}),
    )
    assert made.status_code == 201, made.text
    assert made.json()["name"] == "magento.example.com"

    order = (await open_orders(client))["#000007"]
    assert [i["title"] for i in order["items"]] == ["Trail jacket", "Socks"]
    assert order["weight_lb"] == "2.000"  # Magento's order weight, in lbs
    assert (order["ship_name"], order["ship_company"], order["ship_line2"]) == (
        "Sam Ortiz",
        "Ortiz Outfitters",
        "Suite 300",
    )

    sid, tracking = await ship(client, order["id"])
    assert magento.ship_calls[0]["notify"] is True
    assert magento.ship_calls[0]["tracks"][0]["track_number"] == tracking

    # Magento can't delete a shipment: voiding removes its tracking number...
    assert (await client.post(f"/v1/shipments/{sid}/label/void")).status_code == 200
    assert len(magento.deleted_tracks) == 1
    shipment_id = next(iter(magento.shipments))
    assert magento.shipments[shipment_id]["tracks"] == []

    # ...and the next label's tracking number joins the same shipment, and the buyer is emailed.
    label = await buy(client, sid, await cheapest_test_quote(client, sid))
    assert label.status_code == 200, label.text
    assert len(magento.ship_calls) == 1
    assert magento.track_adds[0]["parent_id"] == shipment_id
    assert magento.track_adds[0]["track_number"] == label.json()["tracking_number"]
    assert magento.emails == [shipment_id]


# ---------------------------------------------------------------- old Shopify routes


async def test_old_shopify_routes_still_work_and_say_they_are_deprecated(
    client: AsyncClient, customer_id: str, woo
):
    await client.post(
        "/v1/sales-channels",
        json=channel(
            customer_id,
            "woocommerce",
            WOO,
            {"consumer_key": "ck_good", "consumer_secret": "cs_good"},
        ),
    )
    old = await client.get("/v1/shopify-stores")
    assert old.status_code == 200 and old.json()["stores"] == []  # Shopify stores only
    assert old.headers["Deprecation"].startswith("@")
    assert "Sunset" not in old.headers  # no end date set
    new = (await client.get("/v1/sales-channels")).json()
    assert [c["platform"] for c in new["channels"]] == ["woocommerce"]
    assert {p["id"]: p["credentials"] for p in new["platforms"]} == {
        "shopify": ["client_id", "client_secret"],
        "woocommerce": ["consumer_key", "consumer_secret"],
        "magento": ["access_token"],
    }
