"""What every sales channel adapter provides, and how to make one for a store.

An adapter talks to one store: it checks the keys, lists the orders waiting to ship, and sends
the tracking number back when a label is bought (and takes it back when the label is voided).
Everything else (import, order -> shipment, retries) is shared in app.modules.orders.service.

    Platform     Address                  Keys (module documents the setup)
    shopify      my-store.myshopify.com   app client ID + secret       (orders.shopify)
    woocommerce  https://store.example    REST consumer key + secret   (orders.woocommerce)
    magento      https://store.example    integration access token     (orders.magento)
"""

import re
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
from typing import Protocol
from urllib.parse import urlparse

import httpx

from app.modules.orders.models import Platform

GRAMS_PER_LB = Decimal("453.59237")
# Weight units as stores name them -> pounds per unit.
LB_PER = {
    "lb": Decimal(1),
    "lbs": Decimal(1),
    "pounds": Decimal(1),
    "oz": Decimal("0.0625"),
    "ounces": Decimal("0.0625"),
    "g": 1 / GRAMS_PER_LB,
    "grams": 1 / GRAMS_PER_LB,
    "kg": 1000 / GRAMS_PER_LB,
    "kgs": 1000 / GRAMS_PER_LB,
    "kilograms": 1000 / GRAMS_PER_LB,
}
CARRIER_NAMES = {"ups": "UPS", "fedex": "FedEx", "usps": "USPS", "dhl": "DHL Express"}


class ChannelError(Exception):
    """A store refused or failed a request. `retryable`: worth trying again later."""

    def __init__(self, message: str, retryable: bool = False) -> None:
        super().__init__(message)
        self.message = message
        self.retryable = retryable


class SkuNotFound(ChannelError):
    """The store has no product (or variant) with this SKU: nothing to update there."""


@dataclass
class OrderLine:
    title: str
    sku: str
    quantity: int
    unit_price: Decimal
    weight_lb: Decimal  # one unit
    hs_code: str = ""
    origin_country: str = ""


@dataclass
class RemoteOrder:
    """An order as a store reports it, in Lanewise's terms."""

    id: str
    number: str
    placed_at: datetime
    email: str
    cancelled: bool
    fulfilled: bool
    total_amount: Decimal
    currency: str
    weight_lb: Decimal
    address: dict[str, str]  # name company line1 line2 city region postal_code country phone
    lines: list[OrderLine] = field(default_factory=list)


class ChannelClient(Protocol):
    async def verify(self) -> str:
        """Checks the address and keys; returns the store's name."""
        ...

    async def open_orders(self) -> tuple[list[RemoteOrder], bool]:
        """Orders waiting to ship, oldest first; the flag is True when every page was read."""
        ...

    async def fulfill(
        self, order_id: str, carrier: str, tracking_number: str, notify_customer: bool
    ) -> str:
        """Marks the order shipped with the tracking number; returns an ID to undo it with."""
        ...

    async def cancel_fulfillment(self, order_id: str, fulfillment_id: str) -> None:
        """Takes back what fulfill() did (the label was voided)."""
        ...

    async def set_stock(self, sku: str, quantity: int) -> None:
        """Sets how many of the product with this SKU the store may still sell.
        Raises SkuNotFound when the store has no such SKU."""
        ...


def to_lb(value: object, unit: str) -> Decimal:
    try:
        return round(Decimal(str(value or 0)) * LB_PER.get(unit.lower().strip(), Decimal(0)), 3)
    except ArithmeticError:
        return Decimal(0)


def money(value: object) -> Decimal:
    try:
        return Decimal(str(value or 0)).quantize(Decimal("0.01"))
    except ArithmeticError:
        return Decimal(0)


def normalize_store_url(value: str, platform_name: str) -> str:
    """'store.example', 'https://store.example/shop/' -> 'https://store.example/shop'.

    https only, and never a private or local network (outside local development), so a
    store can't point Lanewise at internal servers."""
    from app.modules.webhooks.service import unsafe_url_reason

    v = value.strip()
    if not re.match(r"^[a-z][a-z0-9+.-]*://", v, re.I):
        v = "https://" + v
    u = urlparse(v)
    if not u.hostname:
        raise ValueError(
            f"Enter the {platform_name} store's web address, e.g. https://shop.example.com"
        )
    url = f"{u.scheme.lower()}://{u.netloc.lower()}{u.path.rstrip('/')}"
    reason = unsafe_url_reason(url)
    if reason:
        raise ValueError(reason.replace("Webhook URLs", "Store addresses"))
    return url


def normalize_address(platform: Platform, value: str) -> str:
    if platform == Platform.SHOPIFY:
        from app.modules.orders.shopify import normalize_domain

        return normalize_domain(value)
    return normalize_store_url(value, LABELS[platform])


LABELS = {
    Platform.SHOPIFY: "Shopify",
    Platform.WOOCOMMERCE: "WooCommerce",
    Platform.MAGENTO: "Magento",
}

# The keys each platform needs, in the order the connect form asks for them.
CREDENTIALS: dict[Platform, tuple[str, ...]] = {
    Platform.SHOPIFY: ("client_id", "client_secret"),
    Platform.WOOCOMMERCE: ("consumer_key", "consumer_secret"),
    Platform.MAGENTO: ("access_token",),
}


class DemoStoreClient:
    """Stands in for the seeded demo store (local demo only): takes tracking numbers and stock
    levels without calling anything, and reports no new orders. Its open-orders answer is
    marked incomplete, so syncing never closes the seeded orders."""

    def __init__(self, address: str) -> None:
        self.address = address

    async def verify(self) -> str:
        return "Bluewater Shop (demo)"

    async def open_orders(self) -> tuple[list[RemoteOrder], bool]:
        return [], False

    async def fulfill(
        self, order_id: str, carrier: str, tracking_number: str, notify_customer: bool
    ) -> str:
        return f"demo-{order_id}-{tracking_number}"[:80]

    async def cancel_fulfillment(self, order_id: str, fulfillment_id: str) -> None:
        return None

    async def set_stock(self, sku: str, quantity: int) -> None:
        return None


def _demo_store(address: str) -> bool:
    from app.modules.identity.demo import DEMO_STORE_ADDRESS, demo_login_enabled

    return address.rstrip("/") == DEMO_STORE_ADDRESS and demo_login_enabled()


def make_client(
    platform: Platform, address: str, creds: dict[str, str], http: httpx.AsyncClient | None
) -> ChannelClient:
    if _demo_store(address):
        return DemoStoreClient(address)
    if platform != Platform.SHOPIFY:
        # Checked on every use, not only at connect: a host name can be repointed later.
        from app.modules.webhooks.service import unsafe_url_reason

        if reason := unsafe_url_reason(address):
            raise ChannelError(reason.replace("Webhook URLs", "Store addresses"))
    if platform == Platform.WOOCOMMERCE:
        from app.modules.orders.woocommerce import WooCommerceClient

        return WooCommerceClient(address, creds["consumer_key"], creds["consumer_secret"], http)
    if platform == Platform.MAGENTO:
        from app.modules.orders.magento import MagentoClient

        return MagentoClient(address, creds["access_token"], http)
    from app.modules.orders.shopify import ShopifyClient

    return ShopifyClient(address, creds["client_id"], creds["client_secret"], http=http)
