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
    region: str
    postal_code: str
    country: str = "US"
    line1: str = ""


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


@dataclass(frozen=True)
class RateQuote:
    carrier: str
    service: str
    amount: Decimal
    currency: str
    transit_days: int
    quote_id: str


@dataclass(frozen=True)
class LabelResult:
    carrier: str
    tracking_number: str
    label_format: str  # PDF | ZPL
    label_bytes: bytes = field(repr=False)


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
        self.retryable = retryable


class CarrierAdapter(ABC):
    code: str
    name: str

    @abstractmethod
    async def rate(self, request: RateRequest) -> list[RateQuote]: ...

    @abstractmethod
    async def purchase_label(self, quote: RateQuote, request: RateRequest) -> LabelResult: ...

    @abstractmethod
    async def void_label(self, tracking_number: str) -> None: ...

    @abstractmethod
    async def track(self, tracking_number: str) -> list[TrackingEvent]: ...
