import re
from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ContentsType = Literal["merchandise", "gift", "sample", "documents", "returned_goods", "repair"]
Incoterm = Literal["DAP", "DDP"]


def _country(value: str) -> str:
    value = value.strip().upper()
    if not re.fullmatch(r"[A-Z]{2}", value):
        raise ValueError("Use a 2-letter country code, e.g. US, CN, DE")
    return value


class CustomsItemIn(BaseModel):
    description: str = Field(min_length=2, max_length=105, description="What it is, in plain words")
    quantity: int = Field(ge=1, le=99_999)
    unit_value: Decimal = Field(ge=0, le=Decimal("9999999"), decimal_places=2)
    weight_lb: Decimal = Field(gt=0, le=Decimal("2000"), description="Weight of one unit")
    origin_country: str = Field(description="Where it was made (ISO alpha-2)")
    hs_code: str = Field(default="", max_length=14, description="Harmonized System code")
    sku: str = Field(default="", max_length=35)

    _origin = field_validator("origin_country")(lambda cls, v: _country(v))

    @field_validator("hs_code")
    @classmethod
    def _hs(cls, v: str) -> str:
        digits = re.sub(r"[.\s-]", "", v)
        if digits and not re.fullmatch(r"\d{6,10}", digits):
            raise ValueError("HS codes have 6 to 10 digits, e.g. 6109.10")
        return digits

    @field_validator("description")
    @classmethod
    def _plain(cls, v: str) -> str:
        v = " ".join(v.split())
        if v.lower() in {"goods", "items", "stuff", "merchandise", "gift", "parts", "samples"}:
            raise ValueError("Describe the item specifically (e.g. 'Men's cotton t-shirts')")
        return v


class CustomsIn(BaseModel):
    contents_type: ContentsType = "merchandise"
    incoterm: Incoterm = Field(
        default="DAP", description="DAP: receiver pays duties and taxes. DDP: shipper pays."
    )
    currency: str = Field(default="USD", min_length=3, max_length=3)
    invoice_number: str = Field(
        default="", max_length=35, description="Defaults to the shipment number"
    )
    invoice_date: date | None = None
    exporter_tax_id: str = Field(default="", max_length=40)
    importer_tax_id: str = Field(default="", max_length=40)
    items: list[CustomsItemIn] = Field(min_length=1, max_length=100)

    @field_validator("currency")
    @classmethod
    def _currency(cls, v: str) -> str:
        if not re.fullmatch(r"[A-Za-z]{3}", v):
            raise ValueError("Use a 3-letter currency code, e.g. USD")
        return v.upper()

    @model_validator(mode="after")
    def _values(self) -> "CustomsIn":
        if self.contents_type != "documents" and all(i.unit_value == 0 for i in self.items):
            raise ValueError("Give each item its value; only documents can be declared at zero")
        return self


class CustomsItemOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    description: str
    quantity: int
    unit_value: Decimal
    weight_lb: Decimal
    origin_country: str
    hs_code: str
    sku: str


class CustomsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    contents_type: ContentsType
    incoterm: Incoterm
    currency: str
    invoice_number: str
    invoice_date: date
    exporter_tax_id: str
    importer_tax_id: str
    items: list[CustomsItemOut]
    total_value: Decimal
    total_weight_lb: Decimal


class ShipmentCustomsOut(BaseModel):
    """`required` says whether this route needs a declaration; `declaration` is what's filed."""

    required: bool
    locked: bool  # true while the shipment has an active label
    declaration: CustomsOut | None
