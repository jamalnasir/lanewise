import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, Response, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.tenancy import TenantContext, get_tenant_session, get_verified_tenant, require_role
from app.modules.carriers import service
from app.modules.carriers.models import CarrierAccount, CarrierCode, CarrierEnvironment
from app.modules.identity.models import ADMIN_ROLES

router = APIRouter(prefix="/v1/carrier-accounts", tags=["carriers"])
admin_only = require_role(ADMIN_ROLES)


class CarrierAccountIn(BaseModel):
    carrier: CarrierCode = CarrierCode.UPS
    name: str = Field(min_length=1, max_length=80)
    account_number: str = Field(
        min_length=5,
        max_length=40,
        description="UPS shipper number, FedEx or DHL Express account number, or USPS EPS account",
    )
    environment: CarrierEnvironment = CarrierEnvironment.SANDBOX
    client_id: str = Field(min_length=1, max_length=200)
    client_secret: str = Field(min_length=1, max_length=200)
    label_format: Literal["PDF", "ZPL"] = "PDF"
    # FedEx only: a separate API key pair for the Track API project, if it has its own.
    track_client_id: str = Field(default="", max_length=200)
    track_client_secret: str = Field(default="", max_length=200)
    # USPS only: the Customer Registration ID and Mailer IDs tied to the EPS account.
    crid: str = Field(default="", max_length=20)
    mid: str = Field(default="", max_length=20)
    manifest_mid: str = Field(default="", max_length=20)

    @model_validator(mode="after")
    def _usps_ids(self) -> "CarrierAccountIn":
        if self.carrier == CarrierCode.USPS and not (self.crid.strip() and self.mid.strip()):
            raise ValueError("USPS needs the CRID and Mailer ID (MID) of your EPS account")
        return self

    def extra_credentials(self) -> dict[str, str]:
        if self.carrier == CarrierCode.FEDEX and self.track_client_id and self.track_client_secret:
            return {
                "track_client_id": self.track_client_id,
                "track_client_secret": self.track_client_secret,
            }
        if self.carrier == CarrierCode.USPS:
            return {"crid": self.crid, "mid": self.mid, "manifest_mid": self.manifest_mid}
        return {}


class CarrierAccountOut(BaseModel):
    """Credentials are never returned."""

    id: uuid.UUID
    carrier: CarrierCode
    name: str
    account_number_masked: str
    environment: CarrierEnvironment
    label_format: str
    is_active: bool
    last_verified_at: datetime | None
    last_error: str
    created_at: datetime


class CarrierAccountsOut(BaseModel):
    accounts: list[CarrierAccountOut]
    test_carriers_enabled: bool


def _out(a: CarrierAccount) -> CarrierAccountOut:
    num = a.account_number
    return CarrierAccountOut(
        id=a.id,
        carrier=a.carrier,
        name=a.name,
        account_number_masked=("•" * max(len(num) - 3, 0)) + num[-3:],
        environment=a.environment,
        label_format=a.label_format,
        is_active=a.is_active,
        last_verified_at=a.last_verified_at,
        last_error=a.last_error,
        created_at=a.created_at,
    )


@router.get("", response_model=CarrierAccountsOut)
async def list_accounts(
    tenant: TenantContext = Depends(get_verified_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    accounts = await service.list_accounts(session, tenant.tenant_id)
    return CarrierAccountsOut(
        accounts=[_out(a) for a in accounts],
        test_carriers_enabled=service.test_carriers_enabled(),
    )


@router.post("", response_model=CarrierAccountOut, status_code=status.HTTP_201_CREATED)
async def connect_account(
    body: CarrierAccountIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Connect a carrier account. The credentials are checked with the carrier first and
    saved (encrypted) only if they work."""
    account = await service.connect_account(
        session,
        tenant.tenant_id,
        carrier=body.carrier,
        name=body.name,
        account_number=body.account_number,
        environment=body.environment,
        client_id=body.client_id,
        client_secret=body.client_secret,
        label_format=body.label_format,
        extra_credentials=body.extra_credentials(),
    )
    return _out(account)


@router.post("/{account_id}/test", response_model=CarrierAccountOut)
async def test_account(
    account_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    return _out(await service.test_account(session, tenant.tenant_id, account_id))


@router.delete("/{account_id}", status_code=status.HTTP_204_NO_CONTENT)
async def disconnect_account(
    account_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    await service.disconnect_account(session, tenant.tenant_id, account_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
