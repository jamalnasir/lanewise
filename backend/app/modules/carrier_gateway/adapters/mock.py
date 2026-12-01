"""Deterministic sandbox carriers for local dev, demos and tests.

Real adapters (FedEx, UPS, DHL, USPS, regional LTL) follow the same shape, using httpx with
per-carrier timeouts, tenacity retries and a circuit breaker.
"""

import asyncio
import hashlib
import uuid
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal

from app.modules.carrier_gateway.base import (
    CarrierAdapter,
    LabelResult,
    RateQuote,
    RateRequest,
    TrackingEvent,
)


def _distance_factor(request: RateRequest) -> Decimal:
    """Stable pseudo-distance from the city pair, so quotes are repeatable."""
    pair = f"{request.origin.postal_code}-{request.destination.postal_code}".encode()
    return Decimal(int(hashlib.sha256(pair).hexdigest()[:4], 16) % 400 + 20)


class MockCarrier(CarrierAdapter):
    def __init__(
        self,
        code: str,
        name: str,
        services: dict[str, tuple[Decimal, int]],
        latency_s: float = 0.0,
    ):
        self.code = code
        self.name = name
        self._services = services  # service -> (rate per lb-mile factor, transit days)
        self._latency_s = latency_s

    async def rate(self, request: RateRequest) -> list[RateQuote]:
        await asyncio.sleep(self._latency_s)
        weight = Decimal(str(sum(p.weight_lb for p in request.parcels)))
        distance = _distance_factor(request)
        quotes = []
        for service, (factor, days) in self._services.items():
            amount = (Decimal("8.50") + weight * distance * factor / 1000).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )
            quotes.append(
                RateQuote(
                    carrier=self.code,
                    service=service,
                    amount=amount,
                    currency="USD",
                    transit_days=days,
                    quote_id=f"{self.code}_{uuid.uuid4().hex[:12]}",
                )
            )
        return quotes

    async def purchase_label(self, quote: RateQuote, request: RateRequest) -> LabelResult:
        tracking = f"{self.code.upper()}{uuid.uuid4().int % 10**12:012d}"
        zpl = f"^XA^FO50,50^ADN,36,20^FD{tracking}^FS^XZ".encode()
        return LabelResult(self.code, tracking, "ZPL", zpl)

    async def void_label(self, tracking_number: str) -> None:
        return None

    async def track(self, tracking_number: str) -> list[TrackingEvent]:
        return [
            TrackingEvent(tracking_number, "PU", "Picked up", datetime.now(UTC), "Oakland", "CA")
        ]


def default_mock_carriers() -> list[CarrierAdapter]:
    return [
        MockCarrier(
            "swiftline",
            "Swiftline Freight",
            {"LTL Standard": (Decimal("0.9"), 3), "LTL Guaranteed": (Decimal("1.3"), 2)},
        ),
        MockCarrier(
            "baylink",
            "BayLink Express",
            {"Ground": (Decimal("1.1"), 4), "Express": (Decimal("1.8"), 1)},
        ),
        MockCarrier("pacific", "Pacific Dedicated", {"Dedicated Truck": (Decimal("1.5"), 1)}),
    ]
