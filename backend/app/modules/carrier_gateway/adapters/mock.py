"""Built-in test carriers for local development, demos and tests.

Deterministic prices, and labels clearly marked "TEST LABEL" (not valid for shipping).
Enabled when TEST_CARRIERS_ENABLED is true (default in local/test environments only).
"""

import asyncio
import hashlib
import uuid
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal

from app.modules.carrier_gateway.base import (
    CarrierAdapter,
    CarrierError,
    LabelResult,
    RateQuote,
    RateRequest,
    TrackingEvent,
)
from app.modules.carrier_gateway.labels import test_label_pdf, test_label_zpl

_first_seen: dict[str, datetime] = {}


def _distance_factor(request: RateRequest) -> Decimal:
    """Stable pseudo-distance from the postal-code pair, so quotes are repeatable."""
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
        self._services = services  # service name -> (rate factor, transit days)
        self._latency_s = latency_s

    def _price(self, request: RateRequest, factor: Decimal) -> Decimal:
        weight = Decimal(str(sum(p.weight_lb for p in request.parcels)))
        return (Decimal("8.50") + weight * _distance_factor(request) * factor / 1000).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP
        )

    async def rate(self, request: RateRequest) -> list[RateQuote]:
        await asyncio.sleep(self._latency_s)
        return [
            RateQuote(
                carrier=self.code,
                service=service,
                service_code=service,
                amount=self._price(request, factor),
                currency="USD",
                transit_days=days,
                quote_id=f"{self.code}_{uuid.uuid4().hex[:12]}",
            )
            for service, (factor, days) in self._services.items()
        ]

    async def purchase_label(
        self, service_code: str, request: RateRequest, label_format: str = "PDF"
    ) -> LabelResult:
        if service_code not in self._services:
            raise CarrierError(self.code, f"Unknown service {service_code}")
        tracking = f"{self.code.upper()[:3]}{uuid.uuid4().int % 10**12:012d}"
        d, o = request.destination, request.origin
        to_lines = [
            x for x in [d.name, d.company, d.line1, f"{d.city}, {d.region} {d.postal_code}"] if x
        ]
        if label_format == "ZPL":
            data = test_label_zpl(tracking_number=tracking, to_lines=to_lines, service=service_code)
        else:
            data = test_label_pdf(
                carrier_name=self.name,
                service=service_code,
                tracking_number=tracking,
                from_lines=[
                    x for x in [o.name, o.line1, f"{o.city}, {o.region} {o.postal_code}"] if x
                ],
                to_lines=to_lines,
                reference=request.reference,
                weight_lb=sum(p.weight_lb for p in request.parcels),
            )
        return LabelResult(
            carrier=self.code,
            tracking_number=tracking,
            label_format=label_format,
            label_bytes=data,
            carrier_shipment_id=tracking,
            amount=self._price(request, self._services[service_code][0]),
        )

    async def void_label(self, carrier_shipment_id: str) -> None:
        return None

    async def track(self, tracking_number: str) -> list[TrackingEvent]:
        # A scan keeps its original time on every fetch, like a real carrier's.
        scanned_at = _first_seen.setdefault(
            tracking_number, datetime.now(UTC).replace(microsecond=0)
        )
        return [TrackingEvent(tracking_number, "PU", "Picked up", scanned_at, "Oakland", "CA")]


def default_mock_carriers() -> list[CarrierAdapter]:
    return [
        MockCarrier(
            "swiftline",
            "Swiftline Freight (test)",
            {"LTL Standard": (Decimal("0.9"), 3), "LTL Guaranteed": (Decimal("1.3"), 2)},
        ),
        MockCarrier(
            "baylink",
            "BayLink Express (test)",
            {"Ground": (Decimal("1.1"), 4), "Express": (Decimal("1.8"), 1)},
        ),
        MockCarrier(
            "pacific", "Pacific Dedicated (test)", {"Dedicated Truck": (Decimal("1.5"), 1)}
        ),
    ]
