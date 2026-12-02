"""Shopify Admin GraphQL API client (one store).

Auth: the merchant creates an app in their own Shopify Dev Dashboard, installs it on the store
and gives Lanewise its client ID and secret. Lanewise exchanges them for a 24-hour access token
(client credentials grant) and renews it the same way:

  POST https://{shop}.myshopify.com/admin/oauth/access_token   (form: grant_type=client_credentials,
       client_id, client_secret)  ->  {access_token, scope, expires_in}
  POST https://{shop}.myshopify.com/admin/api/{API_VERSION}/graphql.json
       header X-Shopify-Access-Token

The grant only works when the app and the store belong to the same Shopify organization.
Scopes the app needs: read_orders, read_merchant_managed_fulfillment_orders,
write_merchant_managed_fulfillment_orders.
"""

import asyncio
import re
import time
from datetime import datetime
from decimal import Decimal
from typing import Any

import httpx

from app.modules.carrier_gateway.http import system_ssl_context
from app.modules.orders.channels import ChannelError, OrderLine, RemoteOrder, SkuNotFound

API_VERSION = "2026-10"
TIMEOUT = httpx.Timeout(20.0, connect=8.0)
SCOPES = (
    "read_orders",
    "read_merchant_managed_fulfillment_orders",
    "write_merchant_managed_fulfillment_orders",
)
# Extra scopes for stock sync (Lanewise tells Shopify how many of each SKU can be sold).
STOCK_SCOPES = ("read_products", "read_inventory", "write_inventory", "read_locations")
# Shopify's tracking company names; Shopify builds the tracking link for these itself.
TRACKING_COMPANIES = {"ups": "UPS", "fedex": "FedEx", "usps": "USPS", "dhl": "DHL Express"}
GRAMS_PER_LB = Decimal("453.59237")
UNIT_TO_LB = {
    "GRAMS": 1 / GRAMS_PER_LB,
    "KILOGRAMS": 1000 / GRAMS_PER_LB,
    "OUNCES": Decimal("0.0625"),
    "POUNDS": Decimal(1),
}

_tokens: dict[tuple[str, str], tuple[str, float]] = {}
_DOMAIN = re.compile(r"^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$")


class ShopifyError(ChannelError):
    pass


def normalize_domain(value: str) -> str:
    """'my-store', 'my-store.myshopify.com' or an admin URL -> 'my-store.myshopify.com'.

    Only *.myshopify.com hosts are accepted, so a store can't point Lanewise at another server.
    """
    v = value.strip().lower()
    v = re.sub(r"^https?://", "", v).split("/")[0]
    if v and "." not in v:
        v += ".myshopify.com"
    if not _DOMAIN.match(v):
        raise ValueError("Use the store's myshopify.com address, e.g. my-store.myshopify.com")
    return v


# Kept for older imports: a Shopify order is a RemoteOrder.
ShopifyOrder = RemoteOrder


ORDERS_QUERY = """
query Orders($first: Int!, $after: String, $query: String!) {
  orders(first: $first, after: $after, query: $query, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name email createdAt cancelledAt displayFulfillmentStatus currentTotalWeight
      currentTotalPriceSet { shopMoney { amount currencyCode } }
      shippingAddress {
        name company address1 address2 city provinceCode zip countryCodeV2 phone
      }
      lineItems(first: 100) {
        nodes {
          title sku quantity requiresShipping
          originalUnitPriceSet { shopMoney { amount currencyCode } }
          variant {
            inventoryItem {
              harmonizedSystemCode countryCodeOfOrigin
              measurement { weight { value unit } }
            }
          }
        }
      }
    }
  }
}
"""

FULFILLMENT_ORDERS_QUERY = """
query FulfillmentOrders($id: ID!) {
  order(id: $id) { fulfillmentOrders(first: 20) { nodes { id status } } }
}
"""

FULFILL_MUTATION = """
mutation Fulfill($fulfillment: FulfillmentInput!) {
  fulfillmentCreate(fulfillment: $fulfillment) {
    fulfillment { id status }
    userErrors { field message }
  }
}
"""

CANCEL_MUTATION = """
mutation Cancel($id: ID!) {
  fulfillmentCancel(id: $id) {
    fulfillment { id status }
    userErrors { field message }
  }
}
"""

FULFILLABLE = {"OPEN", "IN_PROGRESS"}

VARIANT_QUERY = """
query Variant($q: String!) {
  productVariants(first: 2, query: $q) { nodes { sku inventoryItem { id tracked } } }
}
"""
LOCATION_QUERY = """
query { locations(first: 1, query: "active:true") { nodes { id } } }
"""
TRACK_MUTATION = """
mutation Track($id: ID!) {
  inventoryItemUpdate(id: $id, input: { tracked: true }) { userErrors { field message } }
}
"""
ACTIVATE_MUTATION = """
mutation Activate($item: ID!, $location: ID!) {
  inventoryActivate(inventoryItemId: $item, locationId: $location) { userErrors { field message } }
}
"""
SET_QUANTITY_MUTATION = """
mutation SetQuantity($input: InventorySetQuantitiesInput!) {
  inventorySetQuantities(input: $input) { userErrors { field message } }
}
"""


def _money(node: Any) -> tuple[Decimal, str]:
    shop = ((node or {}).get("shopMoney")) or {}
    try:
        return Decimal(str(shop.get("amount") or 0)), (shop.get("currencyCode") or "USD")
    except ArithmeticError:
        return Decimal(0), "USD"


def _line(node: dict[str, Any]) -> OrderLine | None:
    if node.get("requiresShipping") is False:
        return None  # gift cards, digital goods
    item = ((node.get("variant") or {}).get("inventoryItem")) or {}
    weight = ((item.get("measurement") or {}).get("weight")) or {}
    try:
        lb = Decimal(str(weight.get("value") or 0)) * UNIT_TO_LB.get(weight.get("unit"), 0)
    except ArithmeticError:
        lb = Decimal(0)
    price, _ = _money(node.get("originalUnitPriceSet"))
    return OrderLine(
        title=(node.get("title") or "Item").strip(),
        sku=(node.get("sku") or "").strip(),
        quantity=int(node.get("quantity") or 1),
        unit_price=price,
        weight_lb=round(lb, 3),
        hs_code=re.sub(r"\D", "", item.get("harmonizedSystemCode") or ""),
        origin_country=(item.get("countryCodeOfOrigin") or "").upper(),
    )


def parse_order(node: dict[str, Any]) -> ShopifyOrder:
    a = node.get("shippingAddress") or {}
    total, currency = _money(node.get("currentTotalPriceSet"))
    lines = [line for n in ((node.get("lineItems") or {}).get("nodes") or []) if (line := _line(n))]
    grams = Decimal(str(node.get("currentTotalWeight") or 0))
    weight = (
        grams / GRAMS_PER_LB
        if grams
        else sum((line.weight_lb * line.quantity for line in lines), Decimal(0))
    )
    return ShopifyOrder(
        id=node["id"],
        number=node.get("name") or "",
        placed_at=datetime.fromisoformat(node["createdAt"].replace("Z", "+00:00")),
        email=node.get("email") or "",
        cancelled=bool(node.get("cancelledAt")),
        fulfilled=node.get("displayFulfillmentStatus") == "FULFILLED",
        total_amount=total,
        currency=currency,
        weight_lb=round(weight, 3),
        address={
            "name": (a.get("name") or "").strip(),
            "company": (a.get("company") or "").strip(),
            "line1": (a.get("address1") or "").strip(),
            "line2": (a.get("address2") or "").strip(),
            "city": (a.get("city") or "").strip(),
            "region": (a.get("provinceCode") or "").strip(),
            "postal_code": (a.get("zip") or "").strip(),
            "country": (a.get("countryCodeV2") or "").upper(),
            "phone": (a.get("phone") or "").strip(),
        },
        lines=lines,
    )


class ShopifyClient:
    def __init__(
        self,
        shop_domain: str,
        client_id: str,
        client_secret: str,
        http: httpx.AsyncClient | None = None,
    ) -> None:
        self.shop = shop_domain
        self.client_id = client_id
        self.client_secret = client_secret
        self._http = http

    async def _client(self) -> httpx.AsyncClient:
        if self._http is None:
            self._http = httpx.AsyncClient(timeout=TIMEOUT, verify=system_ssl_context())
        return self._http

    async def _token(self, force: bool = False) -> str:
        key = (self.shop, self.client_id)
        cached = _tokens.get(key)
        if cached and not force and cached[1] > time.time() + 300:
            return cached[0]
        client = await self._client()
        try:
            resp = await client.post(
                f"https://{self.shop}/admin/oauth/access_token",
                data={
                    "grant_type": "client_credentials",
                    "client_id": self.client_id,
                    "client_secret": self.client_secret,
                },
            )
        except httpx.HTTPError as exc:
            raise ShopifyError(f"Can't reach {self.shop}: {exc}", retryable=True) from exc
        if resp.status_code != 200:
            raise ShopifyError(self._token_error(resp), retryable=resp.status_code >= 500)
        body = resp.json()
        token = body.get("access_token")
        if not token:
            raise ShopifyError("Shopify returned no access token")
        _tokens[key] = (token, time.time() + int(body.get("expires_in") or 86399))
        return token

    def _token_error(self, resp: httpx.Response) -> str:
        try:
            body = resp.json()
            code = body.get("error") or ""
            detail = body.get("error_description") or code
        except ValueError:
            code, detail = "", ""
        if resp.status_code == 404:
            return f"No Shopify store at {self.shop}"
        if code == "shop_not_permitted":
            return (
                "Shopify only lets this app connect to stores in the same Shopify organization "
                "as the app. Create the app in the Dev Dashboard of the organization that owns "
                "the store."
            )
        if code in {"invalid_client", "invalid_request"} or resp.status_code in {400, 401}:
            return (
                "Shopify rejected the client ID or secret"
                + (f" ({detail})" if detail else "")
                + ". Check that the app is installed on this store."
            )
        return f"Shopify sign-in failed (HTTP {resp.status_code})"

    async def graphql(self, query: str, variables: dict[str, Any] | None = None) -> dict[str, Any]:
        client = await self._client()
        url = f"https://{self.shop}/admin/api/{API_VERSION}/graphql.json"
        for attempt in range(4):
            headers = {"X-Shopify-Access-Token": await self._token(force=attempt == 1)}
            try:
                resp = await client.post(
                    url, json={"query": query, "variables": variables or {}}, headers=headers
                )
            except httpx.HTTPError as exc:
                raise ShopifyError(f"Can't reach {self.shop}: {exc}", retryable=True) from exc
            if resp.status_code == 401 and attempt == 0:
                continue  # token expired or revoked: get a new one once
            if resp.status_code == 429 and attempt < 3:
                await asyncio.sleep(float(resp.headers.get("Retry-After") or 2))
                continue
            if resp.status_code == 403:
                raise ShopifyError(
                    "The Shopify app is missing access. Give it these scopes and reinstall it: "
                    + ", ".join(SCOPES)
                )
            if resp.status_code != 200:
                raise ShopifyError(
                    f"Shopify error (HTTP {resp.status_code})", retryable=resp.status_code >= 500
                )
            body = resp.json()
            errors = body.get("errors") or []
            if any(((e.get("extensions") or {}).get("code")) == "THROTTLED" for e in errors):
                if attempt < 3:
                    await asyncio.sleep(2)
                    continue
                raise ShopifyError("Shopify is busy (rate limit); try again shortly", True)
            if any(((e.get("extensions") or {}).get("code")) == "ACCESS_DENIED" for e in errors):
                raise ShopifyError(
                    "The Shopify app is missing access. Give it these scopes and reinstall it: "
                    + ", ".join(SCOPES)
                )
            if errors:
                raise ShopifyError("Shopify: " + "; ".join(e.get("message", "") for e in errors))
            return body.get("data") or {}
        raise ShopifyError("Shopify did not accept the request", retryable=True)

    async def shop_name(self) -> str:
        data = await self.graphql("query { shop { name } }")
        return ((data.get("shop") or {}).get("name")) or self.shop

    async def verify(self) -> str:
        """Checks the keys and the order scopes; returns the store's name."""
        name = await self.shop_name()
        await self.graphql(
            ORDERS_QUERY, {"first": 1, "after": None, "query": "fulfillment_status:unfulfilled"}
        )
        return name

    async def open_orders(self, max_pages: int = 10) -> tuple[list[ShopifyOrder], bool]:
        """Unfulfilled open orders, oldest first. The flag is True when every page was read."""
        orders: list[ShopifyOrder] = []
        after = None
        for _ in range(max_pages):
            data = await self.graphql(
                ORDERS_QUERY,
                {
                    "first": 50,
                    "after": after,
                    "query": "status:open fulfillment_status:unfulfilled",
                },
            )
            conn = data.get("orders") or {}
            orders += [parse_order(n) for n in conn.get("nodes") or []]
            page = conn.get("pageInfo") or {}
            if not page.get("hasNextPage"):
                return orders, True
            after = page.get("endCursor")
        return orders, False

    async def fulfill(
        self, order_id: str, carrier: str, tracking_number: str, notify_customer: bool
    ) -> str:
        """Marks the order's open fulfillment orders shipped with the tracking number."""
        data = await self.graphql(FULFILLMENT_ORDERS_QUERY, {"id": order_id})
        nodes = (((data.get("order") or {}).get("fulfillmentOrders")) or {}).get("nodes") or []
        open_ids = [n["id"] for n in nodes if n.get("status") in FULFILLABLE]
        if not open_ids:
            raise ShopifyError("The Shopify order has nothing left to fulfill")
        tracking: dict[str, Any] = {
            "number": tracking_number,
            "company": TRACKING_COMPANIES.get(carrier, carrier.title()),
        }
        data = await self.graphql(
            FULFILL_MUTATION,
            {
                "fulfillment": {
                    "lineItemsByFulfillmentOrder": [{"fulfillmentOrderId": i} for i in open_ids],
                    "trackingInfo": tracking,
                    "notifyCustomer": notify_customer,
                }
            },
        )
        result = data.get("fulfillmentCreate") or {}
        if result.get("userErrors"):
            raise ShopifyError(
                "Shopify: " + "; ".join(e.get("message", "") for e in result["userErrors"])
            )
        fulfillment = result.get("fulfillment") or {}
        if not fulfillment.get("id"):
            raise ShopifyError("Shopify returned no fulfillment")
        return fulfillment["id"]

    # ---------------------------------------------------------------- stock

    _location: str | None = None

    async def _location_id(self) -> str:
        if self._location is None:
            data = await self.graphql(LOCATION_QUERY)
            nodes = ((data.get("locations") or {}).get("nodes")) or []
            if not nodes:
                raise ShopifyError("The Shopify store has no active location to keep stock at")
            self._location = nodes[0]["id"]
        return self._location

    async def _set_quantity(self, item: str, location: str, quantity: int) -> list[dict[str, Any]]:
        """Sets "available" without a compare check. Newer API versions take changeFromQuantity
        (null: no check) per quantity; older ones take ignoreCompareQuantity."""
        line = {"inventoryItemId": item, "locationId": location, "quantity": quantity}
        base = {"name": "available", "reason": "correction"}
        try:
            data = await self.graphql(
                SET_QUANTITY_MUTATION,
                {"input": {**base, "quantities": [{**line, "changeFromQuantity": None}]}},
            )
        except ShopifyError as exc:
            if "changeFromQuantity" not in exc.message:
                raise
            data = await self.graphql(
                SET_QUANTITY_MUTATION,
                {"input": {**base, "ignoreCompareQuantity": True, "quantities": [line]}},
            )
        return (data.get("inventorySetQuantities") or {}).get("userErrors") or []

    async def set_stock(self, sku: str, quantity: int) -> None:
        escaped = sku.replace("\\", "\\\\").replace('"', '\\"')
        data = await self.graphql(VARIANT_QUERY, {"q": f'sku:"{escaped}"'})
        nodes = [
            n
            for n in ((data.get("productVariants") or {}).get("nodes") or [])
            if (n.get("sku") or "") == sku  # the search is fuzzy: keep exact matches only
        ]
        if not nodes:
            raise SkuNotFound(f"No Shopify product has SKU {sku}")
        item = nodes[0]["inventoryItem"]
        if not item.get("tracked"):
            await self.graphql(TRACK_MUTATION, {"id": item["id"]})
        location = await self._location_id()
        errors = await self._set_quantity(item["id"], location, quantity)
        if errors and any("stock" in (e.get("message") or "").lower() for e in errors):
            # Not stocked at this location yet: stock it there, then set it.
            await self.graphql(ACTIVATE_MUTATION, {"item": item["id"], "location": location})
            errors = await self._set_quantity(item["id"], location, quantity)
        if errors:
            raise ShopifyError("Shopify: " + "; ".join(e.get("message", "") for e in errors))

    async def cancel_fulfillment(self, order_id: str, fulfillment_id: str) -> None:
        data = await self.graphql(CANCEL_MUTATION, {"id": fulfillment_id})
        result = data.get("fulfillmentCancel") or {}
        if result.get("userErrors"):
            raise ShopifyError(
                "Shopify: " + "; ".join(e.get("message", "") for e in result["userErrors"])
            )
