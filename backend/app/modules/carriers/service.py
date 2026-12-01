"""Carrier accounts and the adapters a company can use."""

import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.crypto import seal_json, unseal_json
from app.core.db import utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.modules.carrier_gateway.adapters.dhl import DhlExpressAdapter
from app.modules.carrier_gateway.adapters.fedex import FedexAdapter
from app.modules.carrier_gateway.adapters.mock import default_mock_carriers
from app.modules.carrier_gateway.adapters.ups import UpsAdapter
from app.modules.carrier_gateway.adapters.usps import UspsAdapter
from app.modules.carrier_gateway.base import CarrierAdapter, CarrierError
from app.modules.carriers.models import CarrierAccount, CarrierCode

PURPOSE = "carrier-credentials"


class CarrierConnectionError(DomainError):
    status_code = 400
    code = "carrier_connection_failed"


@dataclass(frozen=True)
class CarrierOption:
    """An adapter plus the account it belongs to (None for built-in test carriers)."""

    adapter: CarrierAdapter
    account: CarrierAccount | None

    @property
    def account_id(self) -> uuid.UUID | None:
        return self.account.id if self.account else None

    @property
    def label_format(self) -> str:
        return self.account.label_format if self.account else "PDF"


def adapter_for(account: CarrierAccount) -> CarrierAdapter:
    creds = unseal_json(account.credentials_enc, PURPOSE)
    if account.carrier == CarrierCode.UPS:
        return UpsAdapter(
            account_number=account.account_number,
            client_id=creds["client_id"],
            client_secret=creds["client_secret"],
            environment=account.environment,
        )
    if account.carrier == CarrierCode.FEDEX:
        return FedexAdapter(
            account_number=account.account_number,
            client_id=creds["client_id"],
            client_secret=creds["client_secret"],
            track_client_id=creds.get("track_client_id", ""),
            track_client_secret=creds.get("track_client_secret", ""),
            environment=account.environment,
        )
    if account.carrier == CarrierCode.USPS:
        return UspsAdapter(
            account_number=account.account_number,
            client_id=creds["client_id"],
            client_secret=creds["client_secret"],
            crid=creds.get("crid", ""),
            mid=creds.get("mid", ""),
            manifest_mid=creds.get("manifest_mid", ""),
            environment=account.environment,
        )
    if account.carrier == CarrierCode.DHL:
        return DhlExpressAdapter(
            account_number=account.account_number,
            client_id=creds["client_id"],
            client_secret=creds["client_secret"],
            environment=account.environment,
        )
    raise DomainError(f"Unsupported carrier {account.carrier}")


def test_carriers_enabled() -> bool:
    s = get_settings()
    return s.test_carriers_enabled if s.test_carriers_enabled is not None else s.is_local


async def list_accounts(
    session: AsyncSession, tenant_id: uuid.UUID, active_only: bool = True
) -> list[CarrierAccount]:
    stmt = select(CarrierAccount).where(CarrierAccount.tenant_id == tenant_id)
    if active_only:
        stmt = stmt.where(CarrierAccount.is_active.is_(True))
    return list(await session.scalars(stmt.order_by(CarrierAccount.created_at)))


async def get_account(
    session: AsyncSession, tenant_id: uuid.UUID, account_id: uuid.UUID
) -> CarrierAccount:
    account = await session.scalar(
        select(CarrierAccount).where(
            CarrierAccount.tenant_id == tenant_id, CarrierAccount.id == account_id
        )
    )
    if account is None:
        raise NotFound("Carrier account not found")
    return account


async def carrier_options(session: AsyncSession, tenant_id: uuid.UUID) -> list[CarrierOption]:
    options = [CarrierOption(adapter_for(a), a) for a in await list_accounts(session, tenant_id)]
    if test_carriers_enabled():
        options += [CarrierOption(adapter, None) for adapter in default_mock_carriers()]
    return options


async def option_for(
    session: AsyncSession, tenant_id: uuid.UUID, account_id: uuid.UUID | None, carrier: str
) -> CarrierOption:
    if account_id is not None:
        account = await get_account(session, tenant_id, account_id)
        if not account.is_active:
            raise DomainError("That carrier account is disconnected")
        return CarrierOption(adapter_for(account), account)
    if test_carriers_enabled():
        for adapter in default_mock_carriers():
            if adapter.code == carrier:
                return CarrierOption(adapter, None)
    raise NotFound(f"Carrier {carrier} is not available")


async def _verify(account: CarrierAccount) -> None:
    try:
        await adapter_for(account).verify()
        account.last_verified_at = utcnow()
        account.last_error = ""
    except CarrierError as exc:
        account.last_error = exc.message[:500]
        raise CarrierConnectionError(exc.message) from exc


async def connect_account(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    *,
    carrier: CarrierCode,
    name: str,
    account_number: str,
    environment: str,
    client_id: str,
    client_secret: str,
    label_format: str,
    extra_credentials: dict[str, str] | None = None,
) -> CarrierAccount:
    """extra_credentials: carrier-specific values stored encrypted with the keys, e.g. FedEx
    Track API keys or the USPS CRID and Mailer IDs. Empty values are dropped."""
    creds = {"client_id": client_id.strip(), "client_secret": client_secret.strip()}
    creds |= {k: v.strip() for k, v in (extra_credentials or {}).items() if v and v.strip()}
    account = CarrierAccount(
        tenant_id=tenant_id,
        carrier=carrier,
        name=name.strip(),
        account_number=account_number.strip(),
        environment=environment,
        credentials_enc=seal_json(creds, PURPOSE),
        label_format=label_format,
    )
    await _verify(account)  # only save credentials that work
    session.add(account)
    await session.flush()
    record_event(
        session, tenant_id, "carrier_account.connected", str(account.id), {"carrier": carrier}
    )
    await session.commit()
    return account


async def test_account(
    session: AsyncSession, tenant_id: uuid.UUID, account_id: uuid.UUID
) -> CarrierAccount:
    account = await get_account(session, tenant_id, account_id)
    try:
        await _verify(account)
    finally:
        await session.commit()  # keep last_error / last_verified_at either way
    return account


async def disconnect_account(
    session: AsyncSession, tenant_id: uuid.UUID, account_id: uuid.UUID
) -> None:
    account = await get_account(session, tenant_id, account_id)
    account.is_active = False
    record_event(session, tenant_id, "carrier_account.disconnected", str(account.id), {})
    await session.commit()
