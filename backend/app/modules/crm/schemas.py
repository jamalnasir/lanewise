import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.modules.crm.models import ContactRole, CustomerStatus, CustomerTier


class ContactIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    title: str = Field(default="", max_length=160)
    email: str = Field(default="", max_length=254)
    phone: str = Field(default="", max_length=40)
    is_primary: bool = False
    role: ContactRole | None = Field(
        default=None, description="Defaults to primary for the primary contact, else other"
    )


class CustomerContactPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=160)
    title: str | None = Field(default=None, max_length=160)
    email: str | None = Field(default=None, max_length=254)
    phone: str | None = Field(default=None, max_length=40)
    is_primary: bool | None = None
    role: ContactRole | None = None


class ContactOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    name: str
    title: str
    email: str
    phone: str
    is_primary: bool
    role: ContactRole


class CustomerLocationIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    line1: str = Field(default="", max_length=200)
    city: str = Field(default="", max_length=120)
    region: str = Field(default="", max_length=60)
    postal_code: str = Field(default="", max_length=20)
    country: str = Field(default="US", min_length=2, max_length=2)
    receiving_hours: str = Field(default="", max_length=120, examples=["Mon–Fri 6:00–14:00"])
    dock_notes: str = Field(default="", max_length=2000)


class CustomerLocationOut(CustomerLocationIn):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID


class CustomerContractIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    starts_on: date | None = None
    renews_on: date | None = None
    notes: str = Field(default="", max_length=4000)
    document_id: uuid.UUID | None = None


class CustomerContractOut(CustomerContractIn):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    renews_in_days: int | None = Field(
        default=None, description="Days until renews_on when it is within 60 days (or past)"
    )


class CustomerProfileFields(BaseModel):
    """Fields shared by create and patch (all optional on patch)."""

    legal_name: str = Field(default="", max_length=200)
    website: str = Field(default="", max_length=200)
    industry: str = Field(default="", max_length=60)
    headquarters: str = Field(default="", max_length=300)
    credit_limit: Decimal | None = Field(default=None, ge=0, le=Decimal("9999999999"))
    notes: str = Field(default="", max_length=10_000)
    weekly_report: bool = False
    account_owner_id: uuid.UUID | None = Field(
        default=None, description="A workspace member; the name is filled in from it"
    )


class CustomerIn(CustomerProfileFields):
    name: str = Field(min_length=1, max_length=200)
    tier: CustomerTier = CustomerTier.SMB
    status: CustomerStatus = CustomerStatus.ONBOARDING
    locations_summary: str = ""
    account_owner: str = ""
    contact_preference: str = ""
    payment_terms: str = "Net 30"
    customer_since: date | None = None
    contacts: list[ContactIn] = []
    locations: list[CustomerLocationIn] = []


class CustomerPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    tier: CustomerTier | None = None
    status: CustomerStatus | None = None
    contact_preference: str | None = Field(default=None, max_length=120)
    payment_terms: str | None = Field(default=None, max_length=60)
    customer_since: date | None = None
    legal_name: str | None = Field(default=None, max_length=200)
    website: str | None = Field(default=None, max_length=200)
    industry: str | None = Field(default=None, max_length=60)
    headquarters: str | None = Field(default=None, max_length=300)
    credit_limit: Decimal | None = Field(default=None, ge=0, le=Decimal("9999999999"))
    notes: str | None = Field(default=None, max_length=10_000)
    weekly_report: bool | None = None
    account_owner_id: uuid.UUID | None = Field(
        default=None, description="Send null to clear the owner"
    )


class CustomerStats(BaseModel):
    active_shipments: int = 0
    completed_shipments: int = 0
    on_time_rate: float | None = None
    revenue_30d: Decimal = Decimal(0)
    revenue_prev_30d: Decimal = Decimal(0)
    # Delivery feedback, last 90 days (see the feedback module).
    nps: int | None = None
    nps_responses: int = 0
    avg_rating: float | None = None


class CustomerLastInteraction(BaseModel):
    at: datetime
    channel: str


class CustomerOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    tier: CustomerTier
    status: CustomerStatus
    locations_summary: str
    health_score: int
    account_owner: str
    account_owner_id: uuid.UUID | None
    contact_preference: str
    payment_terms: str
    customer_since: date | None
    legal_name: str
    website: str
    industry: str
    headquarters: str
    credit_limit: Decimal | None
    notes: str
    weekly_report: bool
    contacts: list[ContactOut]
    locations: list[CustomerLocationOut]
    contracts: list[CustomerContractOut]
    stats: CustomerStats = CustomerStats()
    last_interaction: CustomerLastInteraction | None = None


class CustomerCounts(BaseModel):
    all: int = 0
    onboarding: int = 0
    active: int = 0
    growing: int = 0
    at_risk: int = 0
    churned: int = 0


class CustomerPage(BaseModel):
    items: list[CustomerOut]
    total: int
    counts: CustomerCounts = CustomerCounts()


CustomerSort = Literal["name", "active", "on_time", "health"]


# ---------- Import ----------

CustomerImportTarget = Literal[
    "name",
    "legal_name",
    "website",
    "industry",
    "headquarters",
    "payment_terms",
    "credit_limit",
    "primary_contact_name",
    "primary_contact_email",
    "primary_contact_phone",
    "billing_contact_email",
    "notes",
    "skip",
]


class CustomerImportFileIn(BaseModel):
    filename: str = Field(default="customers.csv", max_length=200)
    data_base64: str = Field(
        description="The CSV or Excel (.xlsx, first sheet) file, base64-encoded "
        "(max 2 MB, 5,000 rows)"
    )


class CustomerImportPreviewIn(CustomerImportFileIn):
    mapping: dict[str, CustomerImportTarget] | None = Field(
        default=None, description="Count with this mapping instead of the suggested one"
    )


class CustomerImportColumn(BaseModel):
    column: str
    target: CustomerImportTarget
    match: int = Field(description="How sure the suggested mapping is, 0-100")
    samples: list[str]


class CustomerImportPreviewOut(BaseModel):
    columns: list[CustomerImportColumn]
    rows: int
    new: int
    existing: int
    needs_fix: int
    problems: list[str] = Field(description="First few rows that need a fix, with the reason")


class CustomerImportIn(CustomerImportFileIn):
    mapping: dict[str, CustomerImportTarget] = Field(description="File column → target field")


class CustomerImportSkip(BaseModel):
    row: int
    reason: str


class CustomerImportOut(BaseModel):
    created: int
    merged: int
    skipped: list[CustomerImportSkip]


# ---------- Reports ----------


class CustomerOnTimeBucket(BaseModel):
    start: date
    delivered: int
    on_time: int


class CustomerOnTimeOut(BaseModel):
    days: int
    bucket: Literal["day", "week"]
    buckets: list[CustomerOnTimeBucket]
    delivered: int
    on_time: int


class CustomerWeeklyReportOut(BaseModel):
    to: str
    delivered: int
    on_time: int
    late: list[str]
