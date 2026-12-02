"""Connecting a telematics provider, syncing its readings and matching them to the fleet.

Vehicles match by VIN, then by the provider's vehicle name equal to our vehicle code or plate.
Drivers match by email (Motive gives one), then by full name. Unmatched readings are counted,
not stored, so Settings can say how many of the provider's vehicles and drivers were linked.
"""

import re
import uuid
from datetime import timedelta

import httpx
from sqlalchemy import delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crypto import seal_json, unseal_json
from app.core.db import utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.modules.fleet.models import Driver, DutyStatus, Vehicle
from app.modules.telematics import providers
from app.modules.telematics.models import (
    PROVIDERS,
    DriverHos,
    TelematicsConnection,
    VehiclePosition,
)

PURPOSE = "telematics-credentials"
HTTP: httpx.AsyncClient | None = None  # tests swap in a mock transport
DUTY_TO_FLEET = {
    "driving": DutyStatus.ON_DUTY,
    "on_duty": DutyStatus.ON_DUTY,
    "off_duty": DutyStatus.OFF_DUTY,
    "sleeper": DutyStatus.OFF_DUTY,
}


def _http() -> httpx.AsyncClient:
    return HTTP or httpx.AsyncClient(timeout=httpx.Timeout(20.0, connect=5.0))


async def fetch(provider: str, creds: dict) -> tuple[list, list]:
    http = _http()
    try:
        if provider == "samsara":
            return await providers.samsara(http, creds["token"], creds.get("region", "us"))
        return await providers.motive(http, creds["token"])
    finally:
        if http is not HTTP:
            await http.aclose()


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", s or "").strip().lower()


async def list_connections(session: AsyncSession, t: uuid.UUID) -> list[TelematicsConnection]:
    return list(
        await session.scalars(
            select(TelematicsConnection)
            .where(TelematicsConnection.tenant_id == t)
            .order_by(TelematicsConnection.created_at)
        )
    )


async def get_connection(session: AsyncSession, t: uuid.UUID, provider: str):
    return await session.scalar(
        select(TelematicsConnection).where(
            TelematicsConnection.tenant_id == t, TelematicsConnection.provider == provider
        )
    )


async def connect(
    session: AsyncSession, t: uuid.UUID, provider: str, token: str, region: str = "us"
) -> TelematicsConnection:
    if provider not in PROVIDERS:
        raise NotFound("Unknown provider")
    creds = {"token": token.strip()}
    if provider == "samsara":
        creds["region"] = region if region in providers.SAMSARA_HOSTS else "us"
    try:  # check the token before keeping it
        fixes, clocks = await fetch(provider, creds)
    except providers.ProviderError as e:
        raise DomainError(str(e)) from e
    conn = await get_connection(session, t, provider)
    if conn is None:
        conn = TelematicsConnection(tenant_id=t, provider=provider, credentials_enc="")
        session.add(conn)
    conn.credentials_enc = seal_json(creds, PURPOSE)
    conn.is_active, conn.last_error = True, ""
    record_event(session, t, "telematics.connected", provider, {"provider": provider})
    await _store(session, conn, fixes, clocks)
    await session.commit()
    return conn


async def disconnect(session: AsyncSession, t: uuid.UUID, provider: str) -> None:
    conn = await get_connection(session, t, provider)
    if conn is None:
        raise NotFound("Not connected")
    await session.execute(
        delete(VehiclePosition).where(
            VehiclePosition.tenant_id == t, VehiclePosition.provider == provider
        )
    )
    await session.execute(
        delete(DriverHos).where(DriverHos.tenant_id == t, DriverHos.provider == provider)
    )
    await session.delete(conn)
    record_event(session, t, "telematics.disconnected", provider, {"provider": provider})
    await session.commit()


async def sync(session: AsyncSession, conn: TelematicsConnection) -> None:
    """Fetches and stores the latest readings; a provider error is kept on the connection."""
    try:
        fixes, clocks = await fetch(conn.provider, unseal_json(conn.credentials_enc, PURPOSE))
    except providers.ProviderError as e:
        conn.last_error = str(e)[:500]
        conn.last_synced_at = utcnow()
        await session.commit()
        return
    conn.last_error = ""
    await _store(session, conn, fixes, clocks)
    await session.commit()


async def _store(session: AsyncSession, conn: TelematicsConnection, fixes, clocks) -> None:
    t = conn.tenant_id
    vehicles = list(
        await session.scalars(
            select(Vehicle).where(Vehicle.tenant_id == t, Vehicle.is_active.is_(True))
        )
    )
    by_vin = {v.vin.upper(): v for v in vehicles if v.vin}
    by_name = {}
    for v in vehicles:
        for k in (v.code, v.plate):
            if k:
                by_name.setdefault(_norm(k), v)
    have = {
        p.vehicle_id: p
        for p in await session.scalars(
            select(VehiclePosition).where(VehiclePosition.tenant_id == t)
        )
    }
    matched_v = 0
    for f in fixes:
        v = by_vin.get(f.vin.upper()) if f.vin else None
        v = v or by_name.get(_norm(f.name)) or (by_name.get(_norm(f.plate)) if f.plate else None)
        if v is None:
            continue
        matched_v += 1
        row = have.get(v.id)
        if row is None:
            row = VehiclePosition(tenant_id=t, vehicle_id=v.id)
            session.add(row)
            have[v.id] = row
        elif row.provider != conn.provider and row.recorded_at > f.recorded_at:
            continue  # another provider has a newer reading for this truck
        row.provider, row.external_id = conn.provider, f.external_id
        row.lat, row.lon, row.speed_mph, row.heading = f.lat, f.lon, f.speed_mph, f.heading
        row.location, row.fuel_pct, row.recorded_at = f.location, f.fuel_pct, f.recorded_at
        if f.fuel_pct is not None:
            v.fuel_pct = max(0, min(100, f.fuel_pct))

    drivers = list(
        await session.scalars(
            select(Driver).where(Driver.tenant_id == t, Driver.is_active.is_(True))
        )
    )
    by_email = {_norm(d.email): d for d in drivers if d.email}
    by_dname = {_norm(d.name): d for d in drivers}
    hos = {
        h.driver_id: h
        for h in await session.scalars(select(DriverHos).where(DriverHos.tenant_id == t))
    }
    matched_d = 0
    for c in clocks:
        d = (by_email.get(_norm(c.email)) if c.email else None) or by_dname.get(_norm(c.name))
        if d is None:
            continue
        matched_d += 1
        row = hos.get(d.id)
        if row is None:
            row = DriverHos(tenant_id=t, driver_id=d.id)
            session.add(row)
            hos[d.id] = row
        row.provider, row.external_id, row.duty_status = conn.provider, c.external_id, c.duty_status
        row.drive_left_s, row.shift_left_s = c.drive_left_s, c.shift_left_s
        row.cycle_left_s, row.recorded_at = c.cycle_left_s, c.recorded_at
        if c.duty_status in DUTY_TO_FLEET and d.duty_status != DutyStatus.ON_BREAK:
            d.duty_status = DUTY_TO_FLEET[c.duty_status]

    conn.vehicles_seen, conn.vehicles_matched = len(fixes), matched_v
    conn.drivers_seen, conn.drivers_matched = len(clocks), matched_d
    conn.last_synced_at = utcnow()


async def sync_due(session: AsyncSession, every_seconds: int) -> int:
    due = utcnow() - timedelta(seconds=every_seconds)
    conns = list(
        await session.scalars(
            select(TelematicsConnection).where(
                TelematicsConnection.is_active.is_(True),
                or_(
                    TelematicsConnection.last_synced_at.is_(None),
                    TelematicsConnection.last_synced_at <= due,
                ),
            )
        )
    )
    for conn in conns:
        await sync(session, conn)
    return len(conns)


LIVE_DAYS = 7  # readings older than this aren't shown at all


async def live(session: AsyncSession, t: uuid.UUID):
    since = utcnow() - timedelta(days=LIVE_DAYS)
    positions = list(
        await session.scalars(
            select(VehiclePosition).where(
                VehiclePosition.tenant_id == t, VehiclePosition.recorded_at >= since
            )
        )
    )
    clocks = list(
        await session.scalars(
            select(DriverHos).where(DriverHos.tenant_id == t, DriverHos.recorded_at >= since)
        )
    )
    connected = bool(await list_connections(session, t))
    return connected, positions, clocks
