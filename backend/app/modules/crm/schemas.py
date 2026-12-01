import uuid
from datetime import date

from pydantic import BaseModel, ConfigDict, Field

from app.modules.crm.models import CustomerStatus, CustomerTier


class ContactIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    title: str = ""
    email: str = ""
    phone: str = ""
    is_primary: bool = False


class ContactOut(ContactIn):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID


class CustomerIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    tier: CustomerTier = CustomerTier.SMB
    status: CustomerStatus = CustomerStatus.ONBOARDING
    locations_summary: str = ""
    account_owner: str = ""
    contact_preference: str = ""
    payment_terms: str = "Net 30"
    customer_since: date | None = None
    contacts: list[ContactIn] = []


class CustomerStats(BaseModel):
    active_shipments: int = 0
    completed_shipments: int = 0
    on_time_rate: float | None = None


class CustomerOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    tier: CustomerTier
    status: CustomerStatus
    locations_summary: str
    health_score: int
    account_owner: str
    contact_preference: str
    payment_terms: str
    customer_since: date | None
    contacts: list[ContactOut]
    stats: CustomerStats = CustomerStats()


class CustomerPage(BaseModel):
    items: list[CustomerOut]
    total: int
