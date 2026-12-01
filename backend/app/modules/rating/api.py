from decimal import Decimal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.core.config import get_settings
from app.core.tenancy import TenantContext, get_verified_tenant
from app.modules.carrier_gateway.base import Address, Parcel, RateRequest
from app.modules.carrier_gateway.registry import CarrierRegistry, get_registry
from app.modules.rating.service import shop_rates

router = APIRouter(prefix="/v1/rates", tags=["rating"])


class AddressIn(BaseModel):
    city: str
    region: str
    postal_code: str
    country: str = "US"


class ParcelIn(BaseModel):
    weight_lb: float = Field(gt=0)
    length_in: float = 0
    width_in: float = 0
    height_in: float = 0
    pallets: int = 0


class RateShopIn(BaseModel):
    origin: AddressIn
    destination: AddressIn
    parcels: list[ParcelIn] = Field(min_length=1)


class QuoteOut(BaseModel):
    carrier: str
    service: str
    amount: Decimal
    currency: str
    transit_days: int
    quote_id: str


class FailureOut(BaseModel):
    carrier: str
    reason: str


class RateShopOut(BaseModel):
    quotes: list[QuoteOut]
    failures: list[FailureOut]


@router.post("", response_model=RateShopOut)
async def rate_shop(
    body: RateShopIn,
    _: TenantContext = Depends(get_verified_tenant),
    registry: CarrierRegistry = Depends(get_registry),
) -> RateShopOut:
    request = RateRequest(
        origin=Address(**body.origin.model_dump()),
        destination=Address(**body.destination.model_dump()),
        parcels=tuple(Parcel(**p.model_dump()) for p in body.parcels),
    )
    result = await shop_rates(registry.all(), request, get_settings().carrier_timeout_seconds)
    return RateShopOut(
        quotes=[QuoteOut(**q.__dict__) for q in result.quotes],
        failures=[FailureOut(**f.__dict__) for f in result.failures],
    )
