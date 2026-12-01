"""Road routes for the maps, from an OSRM server (self-hosted, OpenStreetMap data).

A path is a list of [lng, lat] waypoints; the answer is the road geometry through them with its
distance and drive time. Answers are cached (Redis when configured, else in memory) by the
rounded waypoints, since stops and roads rarely change. When OSRM is off, unreachable or finds
no road, the path's answer is None and the map draws a straight line instead.

OSRM's car profile knows nothing of truck restrictions; production can swap in a truck-aware
provider (e.g. Amazon Location Service) behind the same `route_paths`.
"""

import asyncio
import json
import logging
from collections import OrderedDict
from dataclasses import asdict, dataclass

import httpx

from app.core.config import get_settings

log = logging.getLogger(__name__)
CACHE_TTL_SECONDS = 30 * 24 * 3600
MAX_WAYPOINTS = 50
Point = tuple[float, float]  # (lng, lat)


@dataclass(frozen=True)
class Route:
    coords: list[list[float]]  # [[lng, lat], ...] along the roads
    distance_m: float
    duration_s: float


# Tests replace this with a client on a fake OSRM server.
HTTP: httpx.AsyncClient | None = None
_memory: OrderedDict[str, str] = OrderedDict()
_MEMORY_MAX = 2000
_redis = None


def _key(path: list[Point]) -> str:
    return "lw:route:" + ";".join(f"{lng:.4f},{lat:.4f}" for lng, lat in path)


async def _cache_get(key: str) -> str | None:
    url = get_settings().redis_url
    if url:
        try:
            return await _redis_client(url).get(key)
        except Exception:
            log.warning("route cache unavailable", exc_info=True)
            return None
    value = _memory.get(key)
    if value is not None:
        _memory.move_to_end(key)
    return value


async def _cache_set(key: str, value: str) -> None:
    url = get_settings().redis_url
    if url:
        try:
            await _redis_client(url).set(key, value, ex=CACHE_TTL_SECONDS)
        except Exception:
            log.warning("route cache unavailable", exc_info=True)
        return
    _memory[key] = value
    while len(_memory) > _MEMORY_MAX:
        _memory.popitem(last=False)


def _redis_client(url: str):
    global _redis
    if _redis is None:
        import redis.asyncio as redis

        _redis = redis.from_url(
            url, socket_timeout=2, socket_connect_timeout=2, decode_responses=True
        )
    return _redis


def clear_cache() -> None:
    _memory.clear()


async def _osrm(client: httpx.AsyncClient, base: str, path: list[Point]) -> Route | None:
    points = ";".join(f"{lng:.6f},{lat:.6f}" for lng, lat in path)
    try:
        resp = await client.get(
            f"{base.rstrip('/')}/route/v1/driving/{points}",
            params={"overview": "full", "geometries": "geojson", "steps": "false"},
        )
    except httpx.HTTPError as exc:
        log.warning("routing engine unreachable: %s", exc)
        return None
    if resp.status_code != 200:
        # 400 NoRoute / NoSegment: a waypoint off the road network (or outside the region).
        return None
    data = resp.json()
    routes = data.get("routes") or []
    if data.get("code") != "Ok" or not routes:
        return None
    r = routes[0]
    coords = (r.get("geometry") or {}).get("coordinates") or []
    if len(coords) < 2:
        return None
    return Route(
        coords=[[round(c[0], 5), round(c[1], 5)] for c in coords],
        distance_m=float(r.get("distance") or 0),
        duration_s=float(r.get("duration") or 0),
    )


async def route_paths(paths: list[list[Point]]) -> list[Route | None]:
    base = get_settings().routing_url
    if not base:
        return [None] * len(paths)
    client = HTTP or httpx.AsyncClient(timeout=httpx.Timeout(8.0, connect=2.0))

    async def one(path: list[Point]) -> Route | None:
        if len(path) < 2 or len(path) > MAX_WAYPOINTS:
            return None
        key = _key(path)
        cached = await _cache_get(key)
        if cached is not None:
            data = json.loads(cached)
            return Route(**data) if data else None
        route = await _osrm(client, base, path)
        if route is not None:  # don't cache failures: OSRM may still be starting
            await _cache_set(key, json.dumps(asdict(route)))
        return route

    try:
        return list(await asyncio.gather(*(one(p) for p in paths)))
    finally:
        if HTTP is None:
            await client.aclose()
