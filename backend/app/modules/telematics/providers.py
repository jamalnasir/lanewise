"""Samsara and Motive adapters: each returns the fleet's latest vehicle fixes and HOS clocks.

Shapes follow each provider's published REST reference:
- Samsara (api.samsara.com, `Authorization: Bearer <token>`): GET /fleet/vehicles (vin),
  GET /fleet/vehicles/stats?types=gps,fuelPercents, GET /fleet/hos/clocks. Cursor paging
  (`after` / pagination.endCursor + hasNextPage). HOS durations are milliseconds.
- Motive (api.gomotive.com, `X-API-Key`): GET /v1/vehicle_locations, GET /v1/available_time.
  Page paging (`per_page` max 100, `page_no`; pagination.total). Speed is mph and available
  time is seconds.
Reefer temperature isn't read: neither reference documents a current reefer reading per truck.
"""

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx

from app.core.db import utcnow

SAMSARA_HOSTS = {
    "us": "https://api.samsara.com",
    "eu": "https://api.eu.samsara.com",
    "ca": "https://api.ca.samsara.com",
}
MOTIVE_HOST = "https://api.gomotive.com"
MAX_PAGES = 50  # a guard against a paging loop, not a limit real fleets reach


class ProviderError(Exception):
    pass


@dataclass
class VehicleFix:
    external_id: str
    name: str
    vin: str
    plate: str
    lat: float
    lon: float
    speed_mph: float | None
    heading: float | None
    location: str
    fuel_pct: int | None
    recorded_at: datetime


@dataclass
class DriverClock:
    external_id: str
    name: str
    email: str
    duty_status: str
    drive_left_s: int | None
    shift_left_s: int | None
    cycle_left_s: int | None
    recorded_at: datetime


def _time(v: Any) -> datetime | None:
    if not isinstance(v, str) or not v:
        return None
    try:
        t = datetime.fromisoformat(v.replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=UTC)


def _num(v: Any) -> float | None:
    return float(v) if isinstance(v, int | float) and not isinstance(v, bool) else None


async def _get(http: httpx.AsyncClient, url: str, headers: dict, params: dict) -> dict:
    try:
        r = await http.get(url, headers=headers, params=params)
    except httpx.HTTPError as e:
        raise ProviderError(f"Couldn't reach the provider ({type(e).__name__})") from e
    if r.status_code in (401, 403):
        raise ProviderError(
            f"The token was refused (HTTP {r.status_code}). Check it and its read permissions."
        )
    if r.status_code == 429:
        raise ProviderError("The provider's rate limit was reached; the next sync will retry")
    if r.status_code >= 400:
        raise ProviderError(f"The provider answered HTTP {r.status_code}")
    try:
        body = r.json()
    except ValueError as e:
        raise ProviderError("The provider sent a response that isn't JSON") from e
    if not isinstance(body, dict):
        raise ProviderError("The provider sent an unexpected response")
    return body


# ---------------------------------------------------------------- Samsara

SAMSARA_DUTY = {
    "driving": "driving",
    "onDuty": "on_duty",
    "yardMove": "on_duty",
    "offDuty": "off_duty",
    "personalConveyance": "off_duty",
    "sleeperBed": "sleeper",
}


async def _samsara_pages(http, base: str, path: str, token: str, params: dict) -> list[dict]:
    out: list[dict] = []
    after = None
    for _ in range(MAX_PAGES):
        p = dict(params)
        if after:
            p["after"] = after
        body = await _get(http, base + path, {"Authorization": f"Bearer {token}"}, p)
        out.extend(x for x in body.get("data") or [] if isinstance(x, dict))
        page = body.get("pagination") or {}
        after = page.get("endCursor")
        if not page.get("hasNextPage") or not after:
            break
    return out


async def samsara(
    http: httpx.AsyncClient, token: str, region: str = "us"
) -> tuple[list[VehicleFix], list[DriverClock]]:
    base = SAMSARA_HOSTS.get(region, SAMSARA_HOSTS["us"])
    vehicles = await _samsara_pages(http, base, "/fleet/vehicles", token, {"limit": 512})
    info = {str(v.get("id")): v for v in vehicles}
    stats = await _samsara_pages(
        http, base, "/fleet/vehicles/stats", token, {"types": "gps,fuelPercents"}
    )
    fixes: list[VehicleFix] = []
    for s in stats:
        gps = s.get("gps") or {}
        lat, lon = _num(gps.get("latitude")), _num(gps.get("longitude"))
        if lat is None or lon is None:
            continue
        vid = str(s.get("id"))
        v = info.get(vid, {})
        fuel = (s.get("fuelPercent") or {}).get("value")
        geo = gps.get("reverseGeo") or {}
        fixes.append(
            VehicleFix(
                external_id=vid,
                name=str(s.get("name") or v.get("name") or ""),
                vin=str(v.get("vin") or ""),
                plate=str(v.get("licensePlate") or ""),
                lat=lat,
                lon=lon,
                speed_mph=_num(gps.get("speedMilesPerHour")),
                heading=_num(gps.get("headingDegrees")),
                location=str(geo.get("formattedLocation") or gps.get("address") or "")[:200]
                if isinstance(geo, dict)
                else "",
                fuel_pct=round(fuel) if _num(fuel) is not None else None,
                recorded_at=_time(gps.get("time")) or utcnow(),
            )
        )
    clocks_raw = await _samsara_pages(http, base, "/fleet/hos/clocks", token, {"limit": 512})
    now = utcnow()

    def ms(d: dict, key: str, field: str) -> int | None:
        v = _num((d.get(key) or {}).get(field))
        return round(v / 1000) if v is not None else None

    clocks = []
    for c in clocks_raw:
        drv = c.get("driver") or {}
        if not drv.get("id"):
            continue
        cl = c.get("clocks") or {}
        status = (c.get("currentDutyStatus") or {}).get("hosStatusType") or ""
        clocks.append(
            DriverClock(
                external_id=str(drv["id"]),
                name=str(drv.get("name") or ""),
                email="",
                duty_status=SAMSARA_DUTY.get(status, ""),
                drive_left_s=ms(cl, "drive", "driveRemainingDurationMs"),
                shift_left_s=ms(cl, "shift", "shiftRemainingDurationMs"),
                cycle_left_s=ms(cl, "cycle", "cycleRemainingDurationMs"),
                recorded_at=now,
            )
        )
    return fixes, clocks


# ---------------------------------------------------------------- Motive

MOTIVE_DUTY = {
    "driving": "driving",
    "on_duty": "on_duty",
    "yard_move": "on_duty",
    "off_duty": "off_duty",
    "personal_conveyance": "off_duty",
    "sleeper": "sleeper",
}


async def _motive_pages(http, path: str, key: str, list_key: str, item_key: str) -> list[dict]:
    out: list[dict] = []
    for page in range(1, MAX_PAGES + 1):
        body = await _get(
            http,
            MOTIVE_HOST + path,
            {"X-API-Key": key, "X-Metric-Units": "false"},
            {"per_page": 100, "page_no": page},
        )
        items = [x.get(item_key) for x in body.get(list_key) or [] if isinstance(x, dict)]
        out.extend(x for x in items if isinstance(x, dict))
        total = (body.get("pagination") or {}).get("total") or 0
        if not items or page * 100 >= total:
            break
    return out


async def motive(http: httpx.AsyncClient, key: str) -> tuple[list[VehicleFix], list[DriverClock]]:
    vehicles = await _motive_pages(http, "/v1/vehicle_locations", key, "vehicles", "vehicle")
    fixes: list[VehicleFix] = []
    for v in vehicles:
        loc = v.get("current_location") or {}
        lat, lon = _num(loc.get("lat")), _num(loc.get("lon"))
        if lat is None or lon is None:
            continue
        fuel = _num(loc.get("fuel_primary_remaining_percentage"))
        fixes.append(
            VehicleFix(
                external_id=str(v.get("id")),
                name=str(v.get("number") or ""),
                vin=str(v.get("vin") or ""),
                plate=str(v.get("license_plate_number") or ""),
                lat=lat,
                lon=lon,
                speed_mph=_num(loc.get("speed")),
                heading=_num(loc.get("bearing")),
                location=str(loc.get("description") or "")[:200],
                fuel_pct=round(fuel) if fuel is not None else None,
                recorded_at=_time(loc.get("located_at")) or utcnow(),
            )
        )
    users = await _motive_pages(http, "/v1/available_time", key, "users", "user")
    now = utcnow()
    clocks = []
    for u in users:
        if not u.get("id"):
            continue
        at = u.get("available_time") or {}

        def sec(k: str, at: dict = at) -> int | None:
            v = _num(at.get(k))
            return round(v) if v is not None else None

        clocks.append(
            DriverClock(
                external_id=str(u["id"]),
                name=f"{u.get('first_name') or ''} {u.get('last_name') or ''}".strip(),
                email=str(u.get("email") or ""),
                duty_status=MOTIVE_DUTY.get(str(u.get("duty_status") or ""), ""),
                drive_left_s=sec("drive"),
                shift_left_s=sec("shift"),
                cycle_left_s=sec("cycle"),
                recorded_at=now,  # the clocks as of this sync
            )
        )
    return fixes, clocks
