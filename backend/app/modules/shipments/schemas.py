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
    commodity: str = ""
    equipment: str = ""
    special_instructions: str = ""
    route_label: str = ""
    distance_mi: int = Field(ge=0, default=0)
    driver_name: str = ""
    vehicle_label: str = ""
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
    origin_city: str
    origin_region: str
    destination_name: str
    destination_city: str
    destination_region: str
    route_label: str
    distance_mi: int
    pickup_window_start: datetime
    pickup_window_end: datetime
    delivery_window_start: datetime
    delivery_window_end: datetime
    eta: datetime | None
    pallets: int
    weight_lb: int
    commodity: str
    equipment: str
    special_instructions: str
    driver_name: str
    vehicle_label: str
    carrier: str
    service: str
    tracking_number: str
    rate_amount: Decimal | None
    status: ShipmentStatus
    risk_level: RiskLevel
    delay_minutes: int
    status_note: str
    events: list[ShipmentEventOut] = []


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
