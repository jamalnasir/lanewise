"""Shopify store connection, order import, order -> shipment, and tracking write-back,
against a fake Shopify server."""

import json
from decimal import Decimal

import httpx
import pytest
from httpx import AsyncClient

from app.modules.orders import service as orders_service
from app.modules.orders import shopify
from app.modules.orders.shopify import normalize_domain, parse_order
from tests.test_labels import buy, cheapest_test_quote

SHOP = "lanewise-test.myshopify.com"
SECRET = "fake-secret"


def order_node(n: int, *, country: str = "US", grams: int = 1361, hs: str = "6109.10") -> dict:
    us = country == "US"
    return {
        "id": f"gid://shopify/Order/{n}",
        "name": f"#{n}",
        "email": f"buyer{n}@example.com",
        "createdAt": "2026-11-30T15:04:05Z",
        "cancelledAt": None,
        "displayFulfillmentStatus": "UNFULFILLED",
        "currentTotalWeight": grams,
        "currentTotalPriceSet": {"shopMoney": {"amount": "62.50", "currencyCode": "USD"}},
        "shippingAddress": {
            "name": "Maya Chen",
            "company": None,
            "address1": "500 J St" if us else "200 Front St W",
            "address2": "Apt 4",
            "city": "Sacramento" if us else "Toronto",
            "provinceCode": "CA" if us else "ON",
            "zip": "95814" if us else "M5V 3K2",
            "countryCodeV2": country,
            "phone": "+1 916 555 0100",
        },
        "lineItems": {
            "nodes": [
                {
                    "title": "Organic cotton t-shirt",
                    "sku": "TS-01",
                    "quantity": 3,
                    "requiresShipping": True,
                    "originalUnitPriceSet": {
                        "shopMoney": {"amount": "12.50", "currencyCode": "USD"}
                    },
                    "variant": {
                        "inventoryItem": {
                            "harmonizedSystemCode": hs,
                            "countryCodeOfOrigin": "PT",
                            "measurement": {"weight": {"value": 7, "unit": "OUNCES"}},
                        }
                    },
                },
                {
                    "title": "Gift card",
                    "sku": "",
                    "quantity": 1,
                    "requiresShipping": False,
                    "originalUnitPriceSet": {
                        "shopMoney": {"amount": "25.00", "currencyCode": "USD"}
                    },
                    "variant": None,
                },
            ]
        },
    }


class FakeShopify:
    def __init__(self) -> None:
        self.orders = [order_node(1001), order_node(1002, country="CA")]
        self.fulfillments: list[dict] = []
        self.cancelled: list[str] = []
        self.fail_fulfill = False
        self.token_requests = 0

    def handler(self, req: httpx.Request) -> httpx.Response:
        assert req.url.host == SHOP
        if req.url.path == "/admin/oauth/access_token":
            self.token_requests += 1
            form = dict(x.split("=", 1) for x in req.content.decode().split("&"))
            assert form["grant_type"] == "client_credentials"
            if form["client_secret"] != SECRET:
                return httpx.Response(400, json={"error": "invalid_client"})
            return httpx.Response(
                200,
                json={"access_token": "shpat_test", "scope": "read_orders", "expires_in": 86399},
            )
        assert req.url.path == f"/admin/api/{shopify.API_VERSION}/graphql.json"
        assert req.headers["X-Shopify-Access-Token"] == "shpat_test"
        body = json.loads(req.content)
        q, v = body["query"], body["variables"]
        if "shop {" in q:
            return httpx.Response(200, json={"data": {"shop": {"name": "Lanewise Test Shop"}}})
        if "orders(" in q:
            return httpx.Response(
                200,
                json={
                    "data": {
                        "orders": {
                            "pageInfo": {"hasNextPage": False, "endCursor": None},
                            "nodes": self.orders[: v["first"]],
                        }
                    }
                },
            )
        if "fulfillmentOrders" in q:
            return httpx.Response(
                200,
                json={
                    "data": {
                        "order": {
                            "fulfillmentOrders": {
                                "nodes": [
                                    {"id": "gid://shopify/FulfillmentOrder/9", "status": "OPEN"},
                                    {"id": "gid://shopify/FulfillmentOrder/8", "status": "CLOSED"},
                                ]
                            }
                        }
                    }
                },
            )
        if "fulfillmentCreate" in q:
            if self.fail_fulfill:
                errors = [{"field": ["fulfillment"], "message": "Fulfillment order is on hold"}]
                return httpx.Response(
                    200,
                    json={
                        "data": {"fulfillmentCreate": {"fulfillment": None, "userErrors": errors}}
                    },
                )
            self.fulfillments.append(v["fulfillment"])
            return httpx.Response(
                200,
                json={
                    "data": {
                        "fulfillmentCreate": {
                            "fulfillment": {
                                "id": "gid://shopify/Fulfillment/77",
                                "status": "SUCCESS",
                            },
                            "userErrors": [],
                        }
                    }
                },
            )
        if "fulfillmentCancel" in q:
            self.cancelled.append(v["id"])
            return httpx.Response(
                200,
                json={
                    "data": {
                        "fulfillmentCancel": {
                            "fulfillment": {"id": v["id"], "status": "CANCELLED"},
                            "userErrors": [],
                        }
                    }
                },
            )
        return httpx.Response(500)


@pytest.fixture
def fake(monkeypatch) -> FakeShopify:
    shopify._tokens.clear()
    f = FakeShopify()
    monkeypatch.setattr(
        orders_service, "HTTP", httpx.AsyncClient(transport=httpx.MockTransport(f.handler))
    )
    return f


def store_body(customer_id: str, **overrides) -> dict:
    body = {
        "shop_domain": "https://lanewise-test.myshopify.com/admin",
        "client_id": "client-1",
        "client_secret": SECRET,
        "customer_id": customer_id,
        "ship_from": {
            "name": "Oakland DC",
            "line1": "1450 Maritime St",
            "city": "Oakland",
            "region": "CA",
            "postal_code": "94607",
            "country": "US",
        },
    }
    body.update(overrides)
    return body


async def connect(client: AsyncClient, customer_id: str) -> dict:
    resp = await client.post("/v1/shopify-stores", json=store_body(customer_id))
    assert resp.status_code == 201, resp.text
    return resp.json()


async def open_orders(client: AsyncClient) -> dict[str, dict]:
    page = (await client.get("/v1/orders", params={"status": "open"})).json()
    return {o["number"]: o for o in page["items"]}


def test_shop_domains():
    assert normalize_domain("My-Store") == "my-store.myshopify.com"
    assert (
        normalize_domain("https://my-store.myshopify.com/admin/orders") == "my-store.myshopify.com"
    )
    for bad in ("evil.com", "my-store.myshopify.com.evil.com", "127.0.0.1", ""):
        with pytest.raises(ValueError):
            normalize_domain(bad)


def test_parse_order_weights_and_lines():
    o = parse_order(order_node(5, grams=0))
    assert [line.title for line in o.lines] == ["Organic cotton t-shirt"]  # gift card skipped
    assert o.lines[0].weight_lb == Decimal("0.438") and o.lines[0].hs_code == "610910"
    assert o.weight_lb == Decimal("1.314")  # no order weight: 3 x 7 oz
    assert parse_order(order_node(6)).weight_lb == Decimal("3.000")  # 1361 g


async def test_bad_keys_are_not_saved(client: AsyncClient, customer_id: str, fake: FakeShopify):
    resp = await client.post(
        "/v1/shopify-stores", json=store_body(customer_id, client_secret="wrong")
    )
    assert resp.status_code == 400 and "client ID or secret" in resp.json()["error"]["message"]
    resp = await client.post(
        "/v1/shopify-stores", json=store_body(customer_id, shop_domain="evil.example.com")
    )
    assert resp.status_code == 422
    assert (await client.get("/v1/shopify-stores")).json()["stores"] == []


async def test_connect_imports_orders(client: AsyncClient, customer_id: str, fake: FakeShopify):
    store = await connect(client, customer_id)
    assert store["name"] == "Lanewise Test Shop" and store["shop_domain"] == SHOP
    assert store["open_orders"] == 2 and store["customer_name"] == "Test Retail"
    assert "client_secret" not in json.dumps(store)
    orders = await open_orders(client)
    o = orders["#1001"]
    assert o["ship_line1"] == "500 J St" and o["ship_country"] == "US"
    assert len(o["items"]) == 1 and o["items"][0]["quantity"] == 3
    # A second sync imports nothing new; an order fulfilled in Shopify is closed.
    fake.orders = fake.orders[1:]
    resp = await client.post(f"/v1/shopify-stores/{store['id']}/sync")
    assert resp.json()["imported"] == 0 and resp.json()["closed"] == 1
    assert set(await open_orders(client)) == {"#1002"}


async def test_order_to_label_sends_tracking(
    client: AsyncClient, customer_id: str, fake: FakeShopify
):
    await connect(client, customer_id)
    order = (await open_orders(client))["#1001"]
    resp = await client.post(f"/v1/orders/{order['id']}/shipment", json={})
    assert resp.status_code == 201, resp.text
    sid = resp.json()["shipment_id"]
    shipment = (await client.get(f"/v1/shipments/{sid}")).json()
    assert shipment["status"] == "draft" and shipment["weight_lb"] == 3  # 1361 g
    assert shipment["destination_line1"] == "500 J St, Apt 4"
    assert shipment["origin_postal_code"] == "94607"
    assert shipment["customer_reference"] == "Shopify #1001"
    again = await client.post(f"/v1/orders/{order['id']}/shipment", json={})
    assert again.status_code == 409

    label = await buy(client, sid, await cheapest_test_quote(client, sid))
    assert label.status_code == 200, label.text
    tracking = label.json()["tracking_number"]
    assert fake.fulfillments == [
        {
            "lineItemsByFulfillmentOrder": [
                {"fulfillmentOrderId": "gid://shopify/FulfillmentOrder/9"}
            ],
            "trackingInfo": {"number": tracking, "company": label.json()["carrier"].title()},
            "notifyCustomer": True,
        }
    ]
    page = (await client.get("/v1/orders", params={"status": "shipped"})).json()
    shipped = page["items"][0]
    assert shipped["fulfillment_status"] == "sent" and shipped["tracking_number"] == tracking
    assert page["counts"] == {"open": 1, "shipped": 1, "closed": 0}

    # Voiding the label cancels the Shopify fulfillment and reopens the order.
    assert (await client.post(f"/v1/shipments/{sid}/label/void")).status_code == 200
    assert fake.cancelled == ["gid://shopify/Fulfillment/77"]
    reopened = (await open_orders(client))["#1001"]
    assert reopened["fulfillment_status"] == "" and reopened["shipment_id"] == sid


async def test_failed_tracking_update_can_be_retried(
    client: AsyncClient, customer_id: str, fake: FakeShopify
):
    await connect(client, customer_id)
    order = (await open_orders(client))["#1001"]
    sid = (await client.post(f"/v1/orders/{order['id']}/shipment", json={"weight_lb": 2})).json()[
        "shipment_id"
    ]
    fake.fail_fulfill = True
    label = await buy(client, sid, await cheapest_test_quote(client, sid))
    assert label.status_code == 200  # the label is bought either way
    failed = (await client.get("/v1/orders", params={"status": "shipped"})).json()["items"][0]
    assert failed["fulfillment_status"] == "failed" and "on hold" in failed["fulfillment_error"]
    fake.fail_fulfill = False
    retried = await client.post(f"/v1/orders/{order['id']}/fulfillment/retry")
    assert retried.json()["fulfillment_status"] == "sent" and len(fake.fulfillments) == 1


async def test_international_order_gets_customs(
    client: AsyncClient, customer_id: str, fake: FakeShopify
):
    await connect(client, customer_id)
    order = (await open_orders(client))["#1002"]
    sid = (await client.post(f"/v1/orders/{order['id']}/shipment", json={})).json()["shipment_id"]
    customs = (await client.get(f"/v1/shipments/{sid}/customs")).json()
    assert customs["required"] is True
    d = customs["declaration"]
    assert d["invoice_number"] == "1002" and d["incoterm"] == "DAP"
    item = d["items"][0]
    assert item["description"] == "Organic cotton t-shirt" and item["hs_code"] == "610910"
    assert item["origin_country"] == "PT" and item["quantity"] == 3
    assert Decimal(item["unit_value"]) == Decimal("12.50")


async def test_orders_need_sign_in(anon: AsyncClient):
    resp = await anon.get("/v1/orders")
    assert resp.status_code == 401
