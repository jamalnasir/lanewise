"""Telematics: connect Samsara or Motive (owners and admins), and read the latest readings.

The API token is checked against the provider before it's kept, stored encrypted, and never
returned. `GET /v1/telematics/live` is what Tracking, Drivers and shipment pages read: only
real readings from a connected provider, each with the time it was taken.
"""

import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, Response, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import NotFound
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.identity.models import ADMIN_ROLES
from app.modules.telematics import service
from app.modules.telematics.models import PROVIDERS

router = APIRouter(prefix="/v1/telematics", tags=["telematics"])
admin_only = require_role(ADMIN_ROLES)
Provider = Literal["samsara", "motive"]


class ConnectIn(BaseModel):
    token: str = Field(min_length=8, max_length=500)
    region: Literal["us", "eu", "ca"] = "us"  # Samsara only


class ConnectionOut(BaseModel):
    provider: str
    connected: bool
    last_synced_at: datetime | None = None
    last_error: str = ""
    vehicles_seen: int = 0
    vehicles_matched: int = 0
    drivers_seen: int = 0
    drivers_matched: int = 0


class VehicleLive(BaseModel):
    vehicle_id: uuid.UUID
    provider: str
    lat: float
    lon: float
    speed_mph: float | None
    heading: float | None
    location: str
    fuel_pct: int | None
    recorded_at: datetime


class DriverLive(BaseModel):
    driver_id: uuid.UUID
    provider: str
    duty_status: str
    drive_left_s: int | None
    shift_left_s: int | None
    cycle_left_s: int | None
    recorded_at: datetime


class LiveOut(BaseModel):
    connected: bool
    vehicles: list[VehicleLive]
    drivers: list[DriverLive]


def _out(provider: str, c) -> ConnectionOut:
    if c is None:
        return ConnectionOut(provider=provider, connected=False)
    return ConnectionOut(
        provider=provider,
        connected=True,
        last_synced_at=c.last_synced_at,
        last_error=c.last_error,
        vehicles_seen=c.vehicles_seen,
        vehicles_matched=c.vehicles_matched,
        drivers_seen=c.drivers_seen,
        drivers_matched=c.drivers_matched,
    )


@router.get("/connections", response_model=list[ConnectionOut])
async def connections(
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    have = {c.provider: c for c in await service.list_connections(session, tenant.tenant_id)}
    return [_out(p, have.get(p)) for p in PROVIDERS]


@router.put("/connections/{provider}", response_model=ConnectionOut)
async def connect(
    provider: Provider,
    body: ConnectIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    c = await service.connect(session, tenant.tenant_id, provider, body.token, body.region)
    return _out(provider, c)


@router.post("/connections/{provider}/sync", response_model=ConnectionOut)
async def sync_now(
    provider: Provider,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    c = await service.get_connection(session, tenant.tenant_id, provider)
    if c is None:
        raise NotFound("Not connected")
    await service.sync(session, c)
    return _out(provider, c)


@router.delete("/connections/{provider}", status_code=status.HTTP_204_NO_CONTENT)
async def disconnect(
    provider: Provider,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    await service.disconnect(session, tenant.tenant_id, provider)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/live", response_model=LiveOut)
async def live(
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    connected, positions, clocks = await service.live(session, tenant.tenant_id)
    return LiveOut(
        connected=connected,
        vehicles=[VehicleLive.model_validate(p, from_attributes=True) for p in positions],
        drivers=[DriverLive.model_validate(h, from_attributes=True) for h in clocks],
    )
