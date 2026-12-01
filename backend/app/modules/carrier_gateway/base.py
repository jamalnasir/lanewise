"""The one interface every carrier integration implements.

Each adapter lives in `adapters/<carrier>.py`, maps the carrier's API to these normalized
types, and never leaks carrier-specific payloads to the rest of the platform.
"""

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal


@dataclass(frozen=True)
class Address:
    city: str
    region: str  # state / province code, e.g. "CA"
    postal_code: str
    country: str = "US"
    line1: str = ""
    name: str = ""  # person or place, e.g. "Oakland DC" or "Laura Bennett"
    company: str = ""
    phone: str = ""


@dataclass(frozen=True)
class Parcel:
    weight_lb: float
    length_in: float = 0
    width_in: float = 0
    height_in: float = 0
    pallets: int = 0


@dataclass(frozen=True)
class RateRequest:
    origin: Address
    destination: Address
    parcels: tuple[Parcel, ...]
    ship_date: datetime | None = None
    reference: str = ""  # e.g. the shipment number, printed on the label


@dataclass(frozen=True)
class RateQuote:
    carrier: str  # carrier code, e.g. "ups"
    service: str  # display name, e.g. "UPS Ground"
    amount: Decimal
    currency: str
    transit_days: int | None
    quote_id: str
    service_code: str = ""  # carrier's own code, e.g. "03"


@dataclass(frozen=True)
class LabelResult:
    carrier: str
    tracking_number: str
    label_format: str  # PDF | ZPL
    label_bytes: bytes = field(repr=False)
    carrier_shipment_id: str = ""  # what the carrier needs to void it
    amount: Decimal | None = None
    currency: str = "USD"


@dataclass(frozen=True)
class TrackingEvent:
    tracking_number: str
    carrier_code: str  # raw carrier status code, normalized by app.modules.tracking
    description: str
    occurred_at: datetime
    city: str = ""
    region: str = ""


class CarrierError(Exception):
    """Normalized carrier failure. `retryable` tells callers whether a retry can succeed."""

    def __init__(self, carrier: str, message: str, retryable: bool = False):
        super().__init__(f"{carrier}: {message}")
        self.carrier = carrier
        self.message = message
        self.retryable = retryable


class CarrierAdapter(ABC):
    code: str
    name: str

    @abstractmethod
    async def rate(self, request: RateRequest) -> list[RateQuote]: ...

    @abstractmethod
    async def purchase_label(
        self, service_code: str, request: RateRequest, label_format: str = "PDF"
    ) -> LabelResult: ...

    @abstractmethod
    async def void_label(self, carrier_shipment_id: str) -> None: ...

    @abstractmethod
    async def track(self, tracking_number: str) -> list[TrackingEvent]: ...

    async def verify(self) -> None:  # noqa: B027 (optional hook, not abstract)
        """Check the credentials work (raise CarrierError if not). Default: nothing to check."""
