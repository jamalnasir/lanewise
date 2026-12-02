"""WooCommerce REST API client (one store), v3.

Auth: the merchant makes a key in WooCommerce › Settings › Advanced › REST API with
Read/Write permission and gives Lanewise the consumer key and secret. Over https they are sent
as HTTP Basic auth:

  GET  {store}/wp-json/                       site name (public)
  GET  {store}/wp-json/wc/v3/orders?status=processing&per_page=100&page=N
  GET  {store}/wp-json/wc/v3/products?include=1,2,3        weights, virtual/downloadable
  GET  {store}/wp-json/wc/v3/settings/products/woocommerce_weight_unit
  PUT  {store}/wp-json/wc/v3/orders/{id}      {"status": "completed"}
  POST {store}/wp-json/wc/v3/orders/{id}/notes   {"note": ..., "customer_note": true}

WooCommerce has no tracking field of its own, so shipping an order marks it completed and adds
an order note with the carrier and tracking number; with notify_customer the note is a
"note to customer", which WooCommerce emails to the buyer. Voiding the label puts the order
back to processing with a private note. "Processing" orders are the paid ones waiting to ship.
The store's permalinks must not be "Plain" (WooCommerce's REST API needs pretty permalinks).
"""

import asyncio
from datetime import UTC, datetime
from typing import Any

import httpx

from app.modules.carrier_gateway.http import system_ssl_context
from app.modules.orders.channels import (
    CARRIER_NAMES,
    ChannelError,
    OrderLine,
    RemoteOrder,
    SkuNotFound,
    money,
    to_lb,
)

TIMEOUT = httpx.Timeout(20.0, connect=8.0)
PAGE = 100
MAX_PAGES = 10


class WooCommerceClient:
    def __init__(
        self,
        store_url: str,
        consumer_key: str,
        consumer_secret: str,
        http: httpx.AsyncClient | None = None,
    ) -> None:
        self.base = store_url.rstrip("/")
        self.auth = httpx.BasicAuth(consumer_key, consumer_secret)
        self._http = http

    async def _client(self) -> httpx.AsyncClient:
        if self._http is None:
            self._http = httpx.AsyncClient(timeout=TIMEOUT, verify=system_ssl_context())
        return self._http

    async def _call(
        self, method: str, path: str, *, params: dict | None = None, json: Any = None
    ) -> httpx.Response:
        client = await self._client()
        url = f"{self.base}/wp-json/wc/v3{path}"
        for attempt in range(3):
            try:
                resp = await client.request(
                    method, url, params=params, json=json, auth=self.auth, follow_redirects=False
                )
            except httpx.HTTPError as exc:
                raise ChannelError(f"Can't reach {self.base}: {exc}", retryable=True) from exc
            if resp.status_code == 429 and attempt < 2:
                await asyncio.sleep(float(resp.headers.get("Retry-After") or 2))
                continue
            if resp.status_code >= 400:
                raise ChannelError(self._error(resp), retryable=resp.status_code >= 500)
            return resp
        raise ChannelError("WooCommerce is busy (rate limit); try again shortly", retryable=True)

    def _error(self, resp: httpx.Response) -> str:
        try:
            body = resp.json()
            code, message = body.get("code", ""), body.get("message", "")
        except ValueError:
            code, message = "", ""
        if resp.status_code in (301, 302, 307, 308):
            return (
                f"{self.base} redirects to {resp.headers.get('location', 'another address')}: "
                "connect the store with its final https address"
            )
        if resp.status_code == 401 or code in {
            "woocommerce_rest_authentication_error",
            "woocommerce_rest_cannot_view",
        }:
            return (
                "WooCommerce rejected the consumer key or secret. Make a key with Read/Write "
                "permission in WooCommerce › Settings › Advanced › REST API."
            )
        if resp.status_code == 403 or code == "woocommerce_rest_cannot_edit":
            return "The WooCommerce key is read-only: give it Read/Write permission"
        if resp.status_code == 404 and code in ("", "rest_no_route"):
            return (
                f"No WooCommerce REST API at {self.base}. Check the address, that WooCommerce "
                "is active, and that permalinks aren't set to Plain."
            )
        return f"WooCommerce error (HTTP {resp.status_code})" + (f": {message}" if message else "")

    # ---------------------------------------------------------------- reading

    async def verify(self) -> str:
        client = await self._client()
        try:
            site = await client.get(f"{self.base}/wp-json/", follow_redirects=False)
        except httpx.HTTPError as exc:
            raise ChannelError(f"Can't reach {self.base}: {exc}", retryable=True) from exc
        name = ""
        if site.status_code == 200:
            try:
                name = str(site.json().get("name") or "")
            except ValueError:
                name = ""
        await self._call("GET", "/orders", params={"per_page": 1})  # checks the key
        return name.strip() or self.base.split("://", 1)[-1]

    async def _weight_unit(self) -> str:
        try:
            resp = await self._call("GET", "/settings/products/woocommerce_weight_unit")
            return str(resp.json().get("value") or "kg")
        except ChannelError:
            return "kg"  # WooCommerce's default

    async def _products(self, ids: set[int]) -> dict[int, dict[str, Any]]:
        out: dict[int, dict[str, Any]] = {}
        todo = sorted(ids)
        for i in range(0, len(todo), PAGE):
            chunk = todo[i : i + PAGE]
            resp = await self._call(
                "GET",
                "/products",
                params={"include": ",".join(map(str, chunk)), "per_page": PAGE},
            )
            for p in resp.json():
                out[int(p["id"])] = p
        return out

    async def open_orders(self) -> tuple[list[RemoteOrder], bool]:
        raw: list[dict[str, Any]] = []
        complete = False
        for page in range(1, MAX_PAGES + 1):
            resp = await self._call(
                "GET",
                "/orders",
                params={
                    "status": "processing",
                    "per_page": PAGE,
                    "page": page,
                    "orderby": "date",
                    "order": "asc",
                },
            )
            batch = resp.json()
            raw += batch
            pages = int(resp.headers.get("X-WP-TotalPages") or 1)
            if page >= pages or len(batch) < PAGE:
                complete = True
                break
        product_ids = {int(li["product_id"]) for o in raw for li in o.get("line_items") or []}
        products = await self._products(product_ids - {0}) if product_ids else {}
        unit = await self._weight_unit() if products else "kg"
        return [parse_order(o, products, unit) for o in raw], complete

    # ---------------------------------------------------------------- writing

    async def fulfill(
        self, order_id: str, carrier: str, tracking_number: str, notify_customer: bool
    ) -> str:
        name = CARRIER_NAMES.get(carrier, carrier.upper())
        await self._call("PUT", f"/orders/{order_id}", json={"status": "completed"})
        note = await self._call(
            "POST",
            f"/orders/{order_id}/notes",
            json={
                "note": f"Shipped with {name}. Tracking number: {tracking_number}",
                "customer_note": notify_customer,
            },
        )
        return f"note:{note.json().get('id', '')}"

    async def cancel_fulfillment(self, order_id: str, fulfillment_id: str) -> None:
        await self._call("PUT", f"/orders/{order_id}", json={"status": "processing"})
        await self._call(
            "POST",
            f"/orders/{order_id}/notes",
            json={
                "note": (
                    "The shipping label was voided in Lanewise; the order is waiting to ship again."
                ),
                "customer_note": False,
            },
        )

    # ---------------------------------------------------------------- stock

    async def set_stock(self, sku: str, quantity: int) -> None:
        found = (await self._call("GET", "/products", params={"sku": sku, "per_page": 1})).json()
        if not found:
            raise SkuNotFound(f"No WooCommerce product has SKU {sku}")
        item = found[0]
        body = {"manage_stock": True, "stock_quantity": quantity}
        if item.get("type") == "variation" or item.get("parent_id"):
            # A variation (a size, a color) lives under its parent product.
            path = f"/products/{item['parent_id']}/variations/{item['id']}"
        else:
            path = f"/products/{item['id']}"
        await self._call("PUT", path, json=body)


def _placed_at(order: dict[str, Any]) -> datetime:
    raw = order.get("date_created_gmt") or order.get("date_created") or ""
    try:
        dt = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        return datetime.now(UTC)
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def parse_order(
    order: dict[str, Any], products: dict[int, dict[str, Any]], unit: str
) -> RemoteOrder:
    lines: list[OrderLine] = []
    for li in order.get("line_items") or []:
        product = products.get(int(li.get("product_id") or 0), {})
        if product.get("virtual") or product.get("downloadable"):
            continue  # nothing to ship
        quantity = int(li.get("quantity") or 1)
        lines.append(
            OrderLine(
                title=str(li.get("name") or "Item").strip(),
                sku=str(li.get("sku") or "").strip(),
                quantity=quantity,
                unit_price=money(li.get("price")),
                weight_lb=to_lb(product.get("weight"), unit),
            )
        )
    s = order.get("shipping") or {}
    b = order.get("billing") or {}
    has_shipping = bool(s.get("address_1"))
    a = s if has_shipping else b  # no shipping address: WooCommerce ships to the billing one
    name = " ".join(p for p in (a.get("first_name"), a.get("last_name")) if p).strip()
    return RemoteOrder(
        id=str(order["id"]),
        number="#" + str(order.get("number") or order["id"]),
        placed_at=_placed_at(order),
        email=str(b.get("email") or ""),
        cancelled=order.get("status") in ("cancelled", "refunded", "failed", "trash"),
        fulfilled=order.get("status") == "completed",
        total_amount=money(order.get("total")),
        currency=str(order.get("currency") or "USD").upper(),
        weight_lb=sum((line.weight_lb * line.quantity for line in lines), start=to_lb(0, "lb")),
        address={
            "name": name,
            "company": str(a.get("company") or "").strip(),
            "line1": str(a.get("address_1") or "").strip(),
            "line2": str(a.get("address_2") or "").strip(),
            "city": str(a.get("city") or "").strip(),
            "region": str(a.get("state") or "").strip(),
            "postal_code": str(a.get("postcode") or "").strip(),
            "country": str(a.get("country") or "").upper(),
            "phone": str(s.get("phone") or b.get("phone") or "").strip(),
        },
        lines=lines,
    )
