"""Magento 2 / Adobe Commerce REST API client (one store).

Auth: the merchant creates an integration in System › Extensions › Integrations with access to
Sales (orders, shipments) and Stores › Settings, activates it, and gives Lanewise its access
token, sent as a bearer token. Magento 2.4.4+ only accepts that if Stores › Configuration ›
Services › OAuth › "Allow OAuth Access Tokens to be used as standalone Bearer tokens" is Yes.

  GET  {store}/rest/V1/store/storeConfigs            weight unit, store name/URL
  GET  {store}/rest/V1/orders?searchCriteria...       status = processing, oldest first
  POST {store}/rest/V1/order/{id}/ship                {"notify": .., "tracks": [..]} -> shipment id
  GET  {store}/rest/V1/shipments?searchCriteria...    an order's existing shipments
  POST {store}/rest/V1/shipment/track                 add a tracking number to a shipment
  POST {store}/rest/V1/shipment/{id}/emails           email the buyer the shipment
  GET  {store}/rest/V1/shipment/{id}                  its tracking numbers
  DELETE {store}/rest/V1/shipment/track/{id}          remove a tracking number (label voided)

Magento can't delete a shipment over the API, so voiding a label removes its tracking number
from the shipment; buying a new label adds the new tracking number to the same shipment.
"Processing" orders are the paid (invoiced) ones waiting to ship.
"""

import asyncio
from datetime import UTC, datetime
from typing import Any
from urllib.parse import quote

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
CARRIER_CODES = {"ups": "ups", "fedex": "fedex", "usps": "usps", "dhl": "dhl"}


def _criteria(filters: list[tuple[str, str, str]], **extra: str | int) -> dict[str, str | int]:
    """searchCriteria query parameters: each (field, value, condition) is ANDed."""
    params: dict[str, str | int] = {}
    for i, (name, value, cond) in enumerate(filters):
        prefix = f"searchCriteria[filterGroups][{i}][filters][0]"
        params[f"{prefix}[field]"] = name
        params[f"{prefix}[value]"] = value
        params[f"{prefix}[conditionType]"] = cond
    for k, v in extra.items():
        params[f"searchCriteria[{k}]"] = v
    return params


class MagentoClient:
    def __init__(self, store_url: str, access_token: str, http: httpx.AsyncClient | None = None):
        self.base = store_url.rstrip("/")
        self.token = access_token
        self._http = http

    async def _client(self) -> httpx.AsyncClient:
        if self._http is None:
            self._http = httpx.AsyncClient(timeout=TIMEOUT, verify=system_ssl_context())
        return self._http

    async def _call(
        self, method: str, path: str, *, params: dict | None = None, json: Any = None
    ) -> Any:
        client = await self._client()
        for attempt in range(3):
            try:
                resp = await client.request(
                    method,
                    f"{self.base}/rest/V1{path}",
                    params=params,
                    json=json,
                    headers={"Authorization": f"Bearer {self.token}"},
                    follow_redirects=False,
                )
            except httpx.HTTPError as exc:
                raise ChannelError(f"Can't reach {self.base}: {exc}", retryable=True) from exc
            if resp.status_code == 429 and attempt < 2:
                await asyncio.sleep(float(resp.headers.get("Retry-After") or 2))
                continue
            if resp.status_code >= 400 or resp.status_code in (301, 302, 307, 308):
                raise ChannelError(self._error(resp), retryable=resp.status_code >= 500)
            return resp.json() if resp.content else None
        raise ChannelError("Magento is busy (rate limit); try again shortly", retryable=True)

    def _error(self, resp: httpx.Response) -> str:
        try:
            body = resp.json()
            message = str(body.get("message") or "")
            for i, p in enumerate(body.get("parameters") or []):  # "%1" placeholders
                message = message.replace(f"%{i + 1}", str(p))
            if isinstance(body.get("parameters"), dict):
                for k, v in body["parameters"].items():
                    message = message.replace(f"%{k}", str(v))
        except ValueError:
            message = ""
        if resp.status_code in (301, 302, 307, 308):
            return (
                f"{self.base} redirects to {resp.headers.get('location', 'another address')}: "
                "connect the store with its final https address"
            )
        if resp.status_code == 401:
            return (
                "Magento rejected the access token. Check the integration is active, and that "
                "Stores › Configuration › Services › OAuth allows access tokens as bearer tokens."
            )
        if resp.status_code == 403:
            return (
                "The Magento integration can't do this: give it access to Sales (orders and "
                "shipments) and Stores › Settings"
            )
        if resp.status_code == 404 and not message:
            return f"No Magento REST API at {self.base}. Check the address."
        return f"Magento error (HTTP {resp.status_code})" + (f": {message}" if message else "")

    # ---------------------------------------------------------------- reading

    async def _config(self) -> dict[str, Any]:
        configs = await self._call("GET", "/store/storeConfigs")
        return (configs or [{}])[0]

    async def verify(self) -> str:
        config = await self._config()
        await self._call("GET", "/orders", params=_criteria([], pageSize=1))  # checks Sales access
        url = str(config.get("base_url") or self.base)
        return url.split("://", 1)[-1].strip("/") or self.base

    async def open_orders(self) -> tuple[list[RemoteOrder], bool]:
        unit = str((await self._config()).get("weight_unit") or "lbs")
        orders: list[RemoteOrder] = []
        for page in range(1, MAX_PAGES + 1):
            body = await self._call(
                "GET",
                "/orders",
                params={
                    **_criteria([("status", "processing", "eq")], pageSize=PAGE, currentPage=page),
                    "searchCriteria[sortOrders][0][field]": "created_at",
                    "searchCriteria[sortOrders][0][direction]": "ASC",
                },
            )
            items = (body or {}).get("items") or []
            orders += [parse_order(o, unit) for o in items]
            total = int((body or {}).get("total_count") or 0)
            if page * PAGE >= total or len(items) < PAGE:
                return orders, True
        return orders, False

    # ---------------------------------------------------------------- writing

    async def _existing_shipment(self, order_id: str) -> int | None:
        body = await self._call(
            "GET", "/shipments", params=_criteria([("order_id", order_id, "eq")], pageSize=1)
        )
        items = (body or {}).get("items") or []
        return int(items[0]["entity_id"]) if items else None

    async def fulfill(
        self, order_id: str, carrier: str, tracking_number: str, notify_customer: bool
    ) -> str:
        track = {
            "track_number": tracking_number,
            "title": CARRIER_NAMES.get(carrier, carrier.upper()),
            "carrier_code": CARRIER_CODES.get(carrier, "custom"),
        }
        shipment_id = await self._existing_shipment(order_id)
        if shipment_id is None:
            shipment_id = int(
                await self._call(
                    "POST",
                    f"/order/{order_id}/ship",
                    json={"notify": notify_customer, "appendComment": False, "tracks": [track]},
                )
            )
            shipment = await self._call("GET", f"/shipment/{shipment_id}")
            tracks = (shipment or {}).get("tracks") or []
            mine = [t for t in tracks if t.get("track_number") == tracking_number]
            track_id = int((mine or tracks)[0]["entity_id"]) if (mine or tracks) else 0
        else:
            # A label was voided earlier: the shipment stays, the new tracking number joins it.
            added = await self._call(
                "POST",
                "/shipment/track",
                json={"entity": {"order_id": int(order_id), "parent_id": shipment_id, **track}},
            )
            track_id = int((added or {}).get("entity_id") or 0)
            if notify_customer:
                await self._call("POST", f"/shipment/{shipment_id}/emails")
        return f"{shipment_id}/{track_id}"

    async def cancel_fulfillment(self, order_id: str, fulfillment_id: str) -> None:
        _, _, track_id = fulfillment_id.partition("/")
        if not track_id or track_id == "0":
            raise ChannelError("Lanewise doesn't know which Magento tracking number to remove")
        await self._call("DELETE", f"/shipment/track/{track_id}")

    # ---------------------------------------------------------------- stock

    async def set_stock(self, sku: str, quantity: int) -> None:
        """Sets the product's quantity (single-source inventory: Magento's default source)."""
        path_sku = quote(sku, safe="")
        try:
            item = await self._call("GET", f"/stockItems/{path_sku}")
        except ChannelError as exc:
            if "HTTP 404" in exc.message or "doesn't exist" in exc.message.lower():
                raise SkuNotFound(f"No Magento product has SKU {sku}") from exc
            raise
        await self._call(
            "PUT",
            f"/products/{path_sku}/stockItems/{int((item or {}).get('item_id') or 0)}",
            json={"stockItem": {"qty": quantity, "is_in_stock": quantity > 0}},
        )


def _placed_at(order: dict[str, Any]) -> datetime:
    raw = str(order.get("created_at") or "")
    try:
        dt = datetime.fromisoformat(raw.replace(" ", "T"))
    except ValueError:
        return datetime.now(UTC)
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)  # Magento stores UTC


def _address(order: dict[str, Any]) -> dict[str, Any]:
    for assignment in (order.get("extension_attributes") or {}).get("shipping_assignments") or []:
        address = ((assignment or {}).get("shipping") or {}).get("address")
        if address:
            return address
    return order.get("billing_address") or {}


def parse_order(order: dict[str, Any], unit: str) -> RemoteOrder:
    lines: list[OrderLine] = []
    for item in order.get("items") or []:
        if item.get("parent_item_id") or item.get("is_virtual"):
            continue  # a configurable product's child row, or nothing to ship
        quantity = int(float(item.get("qty_ordered") or 1))
        lines.append(
            OrderLine(
                title=str(item.get("name") or "Item").strip(),
                sku=str(item.get("sku") or "").strip(),
                quantity=quantity,
                unit_price=money(item.get("price")),
                weight_lb=to_lb(item.get("weight"), unit),
            )
        )
    a = _address(order)
    street = [str(s).strip() for s in (a.get("street") or []) if str(s).strip()]
    name = " ".join(p for p in (a.get("firstname"), a.get("lastname")) if p).strip()
    total_weight = to_lb(order.get("weight"), unit)
    return RemoteOrder(
        id=str(order["entity_id"]),
        number="#" + str(order.get("increment_id") or order["entity_id"]),
        placed_at=_placed_at(order),
        email=str(order.get("customer_email") or ""),
        cancelled=order.get("state") in ("canceled", "closed"),
        fulfilled=order.get("state") == "complete",
        total_amount=money(order.get("grand_total")),
        currency=str(order.get("order_currency_code") or "USD").upper(),
        weight_lb=total_weight
        or sum((line.weight_lb * line.quantity for line in lines), start=to_lb(0, "lb")),
        address={
            "name": name,
            "company": str(a.get("company") or "").strip(),
            "line1": street[0] if street else "",
            "line2": ", ".join(street[1:]),
            "city": str(a.get("city") or "").strip(),
            "region": str(a.get("region_code") or "").strip(),
            "postal_code": str(a.get("postcode") or "").strip(),
            "country": str(a.get("country_id") or "").upper(),
            "phone": str(a.get("telephone") or "").strip(),
        },
        lines=lines,
    )
