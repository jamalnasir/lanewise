import uuid
from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.modules.shipments.models import RiskLevel, ShipmentStatus


class StopIn(BaseModel):
    name: str
    city: str
    region: str
    window_start: datetime
    window_end: datetime
    # Needed to buy a carrier label (optional for planning-only shipments).
    line1: str = Field(default="", max_length=160)
    postal_code: str = Field(default="", max_length=20)
    country: str = Field(default="US", min_length=2, max_length=2)
    phone: str = Field(default="", max_length=30)
    contact: str = Field(default="", max_length=120)

    @model_validator(mode="after")
    def _window_order(self) -> "StopIn":
        if self.window_end <= self.window_start:
            raise ValueError("window_end must be after window_start")
        return self


class ShipmentCreate(BaseModel):
    customer_id: uuid.UUID
    customer_reference: str = ""
    pickup: StopIn
    delivery: StopIn
    pallets: int = Field(ge=0, default=0)
    weight_lb: int = Field(gt=0)
    length_in: Decimal | None = Field(default=None, gt=0, le=200)
    width_in: Decimal | None = Field(default=None, gt=0, le=200)
    height_in: Decimal | None = Field(default=None, gt=0, le=200)
    commodity: str = ""
    equipment: str = ""
    special_instructions: str = ""
    route_label: str = ""
    distance_mi: int = Field(ge=0, default=0)
    driver_name: str = ""
    vehicle_label: str = ""
    # A driver and vehicle from the fleet; their names replace driver_name / vehicle_label.
    driver_id: uuid.UUID | None = None
    vehicle_id: uuid.UUID | None = None
    book: bool = True  # False saves a draft


class TransitionIn(BaseModel):
    status: ShipmentStatus
    description: str = ""
    location: str = ""


class ShipmentEventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    status: ShipmentStatus
    description: str
    location: str
    occurred_at: datetime


class ShipmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    number: str
    customer_id: uuid.UUID
    customer_name: str = ""
    customer_reference: str
    origin_name: str
    origin_line1: str
    origin_city: str
    origin_region: str
    origin_postal_code: str
    origin_country: str
    origin_phone: str
    destination_name: str
    destination_contact: str
    destination_line1: str
    destination_city: str
    destination_region: str
    destination_postal_code: str
    destination_country: str
    destination_phone: str
    route_label: str
    distance_mi: int
    pickup_window_start: datetime
    pickup_window_end: datetime
    delivery_window_start: datetime
    delivery_window_end: datetime
    eta: datetime | None
    pallets: int
    weight_lb: int
    length_in: Decimal | None
    width_in: Decimal | None
    height_in: Decimal | None
    commodity: str
    equipment: str
    special_instructions: str
    driver_name: str
    vehicle_label: str
    driver_id: uuid.UUID | None = None
    vehicle_id: uuid.UUID | None = None
    carrier: str
    service: str
    tracking_number: str
    rate_amount: Decimal | None
    rate_currency: str
    carrier_account_id: uuid.UUID | None
    service_code: str
    label_format: str
    label_created_at: datetime | None
    label_voided_at: datetime | None
    tracking_checked_at: datetime | None
    status: ShipmentStatus
    risk_level: RiskLevel
    risk_source: str = Field(default="rules", description="rules, model (predictions) or exception")
    delay_minutes: int
    predicted_delivery_at: datetime | None = Field(
        default=None, description="From the company's delivery-time model, when it's active"
    )
    late_probability: Decimal | None = Field(
        default=None, description="Chance of delivering after the window (0-1), when active"
    )
    status_note: str
    events: list[ShipmentEventOut] = []
    share_url: str = Field(
        default="",
        description="Public ETA page for this shipment (no sign-in; no prices or contacts)",
    )
    driver_photo_version: str = Field(
        default="", description="Set when the assigned driver has an uploaded photo"
    )


class ShipmentCounts(BaseModel):
    all: int = 0
    in_transit: int = 0
    at_risk: int = 0
    delayed: int = 0
    delivered: int = 0
    exceptions: int = 0


class ShipmentPage(BaseModel):
    items: list[ShipmentOut]
    total: int
    counts: ShipmentCounts


# ---------------------------------------------------------------- rates & labels


class ShipmentQuoteOut(BaseModel):
    carrier_account_id: uuid.UUID | None  # None = built-in test carrier
    carrier: str
    carrier_name: str
    service: str
    service_code: str
    amount: Decimal
    currency: str
    transit_days: int | None
    test_carrier: bool
    # Set by the first shipping rule that matches the shipment.
    recommended: bool = False
    excluded_reason: str = ""  # why the rule set this quote aside ("" = allowed)
    # From the company's late-delivery model, for carriers and services it has history for.
    on_time_probability: float | None = None
    expected_cost: Decimal | None = Field(
        default=None, description="Price + chance of lateness x the company's late-delivery cost"
    )
    best_value: bool = Field(default=False, description="Lowest expected cost of the quotes")


class ShipmentQuoteFailureOut(BaseModel):
    carrier: str
    carrier_name: str
    reason: str


class LabelCreditOut(BaseModel):
    """The Lanewise fee each label takes from prepaid credit, and what's left."""

    fee: Decimal
    balance: Decimal
    currency: str
    enough: bool


class AppliedRuleOut(BaseModel):
    id: uuid.UUID
    name: str
    summary: str
    note: str = ""  # e.g. no quote met the rule


class RatesOut(BaseModel):
    quotes: list[ShipmentQuoteOut]
    failures: list[ShipmentQuoteFailureOut]
    rule: AppliedRuleOut | None = None  # the shipping rule that matched, if any
    credit: LabelCreditOut | None = None  # None when Lanewise label fees are off


class BuyLabelIn(BaseModel):
    carrier_account_id: uuid.UUID | None = None
    carrier: str = Field(min_length=1, max_length=40)
    service_code: str = Field(min_length=1, max_length=40)
