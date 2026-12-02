"""Dated API versions, response downgrades and deprecations.

How a request gets its version (the first that applies):
  1. the `Lanewise-Version: YYYY-MM-DD` header (must be a version listed below, else 400),
  2. for an API key, the version the key is pinned to (set when the key was made),
  3. the latest version (people using the app always see the latest).
Every response says which version it used in the `Lanewise-Version` header.

Making a breaking change:
  1. Change the API to the new shape (the code only ever produces the latest shape).
  2. Add an ApiVersion dated the release day, with a VersionChange whose `downgrade`
     turns the new response body back into the old one for the affected endpoints.
  3. Older callers keep receiving the old shape until they move their key (Settings ›
     Developers) or send a newer header. The changelog page is built from this list.
Additive changes (new endpoints, new optional fields, new response fields) need no version.

Retiring an endpoint: add it to DEPRECATIONS. Its responses then carry `Deprecation`, `Sunset`
and `Link` headers (RFC 9745 / RFC 8594), the request log marks those calls, and the docs show
it as deprecated.
"""

import re
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from email.utils import format_datetime
from typing import Any

VERSION_HEADER = "Lanewise-Version"
DOCS_CHANGELOG = "/developers/changelog"


@dataclass(frozen=True)
class VersionChange:
    """One breaking change. `endpoints` are "METHOD /path/{template}" strings."""

    description: str
    endpoints: tuple[str, ...]
    downgrade: Callable[[Any], Any]  # a latest-shape response body -> the previous shape


@dataclass(frozen=True)
class ApiVersion:
    date: str  # YYYY-MM-DD
    summary: str
    changes: tuple[VersionChange, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class Deprecation:
    since: str  # YYYY-MM-DD: when callers were told
    sunset: str | None = None  # YYYY-MM-DD: when it stops working, if decided
    replacement: str = ""  # "METHOD /path" to use instead
    note: str = ""


# Oldest first. Never remove or re-date a version: keys stay pinned to them.
VERSIONS: list[ApiVersion] = [
    ApiVersion(
        "2026-12-03",
        "First dated version: the API as documented in the reference on this date.",
    ),
]

# "METHOD /path/{template}" -> Deprecation
_STORES = "Shopify-only routes from before WooCommerce and Magento; they keep working."
DEPRECATIONS: dict[str, Deprecation] = {
    "GET /v1/shopify-stores": Deprecation(
        "2026-12-03", replacement="GET /v1/sales-channels", note=_STORES
    ),
    "POST /v1/shopify-stores": Deprecation(
        "2026-12-03", replacement="POST /v1/sales-channels", note=_STORES
    ),
    "POST /v1/shopify-stores/{store_id}/sync": Deprecation(
        "2026-12-03", replacement="POST /v1/sales-channels/{channel_id}/sync", note=_STORES
    ),
    "DELETE /v1/shopify-stores/{store_id}": Deprecation(
        "2026-12-03", replacement="DELETE /v1/sales-channels/{channel_id}", note=_STORES
    ),
}

_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def latest() -> str:
    return VERSIONS[-1].date


def known(version: str) -> bool:
    return any(v.date == version for v in VERSIONS)


class UnknownVersion(ValueError):
    pass


def parse_header(value: str | None) -> str | None:
    """The version a Lanewise-Version header asks for (None when absent)."""
    if value is None or not value.strip():
        return None
    v = value.strip()
    if not _DATE.match(v) or not known(v):
        valid = ", ".join(x.date for x in VERSIONS)
        raise UnknownVersion(f"Unknown {VERSION_HEADER} {v!r}. Use one of: {valid}.")
    return v


def changes_after(version: str) -> list[VersionChange]:
    """Changes made after `version`, newest first: the order to undo them in."""
    idx = next(i for i, v in enumerate(VERSIONS) if v.date == version)
    return [c for v in reversed(VERSIONS[idx + 1 :]) for c in reversed(v.changes)]


def downgrades_for(version: str, endpoint: str) -> list[Callable[[Any], Any]]:
    return [c.downgrade for c in changes_after(version) if endpoint in c.endpoints]


def deprecation_headers(endpoint: str) -> dict[str, str]:
    d = DEPRECATIONS.get(endpoint)
    if d is None:
        return {}
    since = datetime.combine(date.fromisoformat(d.since), datetime.min.time(), UTC)
    headers = {
        "Deprecation": f"@{int(since.timestamp())}",
        "Link": f'<{DOCS_CHANGELOG}#deprecations>; rel="deprecation"; type="text/html"',
    }
    if d.sunset:
        end = datetime.combine(date.fromisoformat(d.sunset), datetime.min.time(), UTC)
        headers["Sunset"] = format_datetime(end, usegmt=True)
    return headers


def endpoint_of(scope: dict) -> str | None:
    """'METHOD /path/{template}' for the route that served this request (None if no route)."""
    route = scope.get("route")
    path = getattr(route, "path_format", None) or getattr(route, "path", None)
    return f"{scope.get('method', '')} {path}" if path else None


def install(app) -> None:
    """Reads Lanewise-Version, and on the way out downgrades the body for older versions and
    adds the version and any deprecation headers. API-key auth fills in a key's pinned version
    (request.state.api_version) when the header is absent."""
    import json

    from fastapi import Request
    from fastapi.responses import JSONResponse, Response

    @app.middleware("http")
    async def api_version(request: Request, call_next):
        try:
            request.state.api_version = parse_header(request.headers.get(VERSION_HEADER))
        except UnknownVersion as exc:
            return JSONResponse(
                {"error": {"code": "unknown_version", "message": str(exc)}},
                status_code=400,
                headers={VERSION_HEADER: latest()},
            )
        response = await call_next(request)
        version = getattr(request.state, "api_version", None) or latest()
        endpoint = endpoint_of(request.scope)
        if endpoint:
            fns = downgrades_for(version, endpoint) if version != latest() else []
            is_json = response.headers.get("content-type", "").startswith("application/json")
            if fns and response.status_code < 400 and is_json:
                raw = b"".join([chunk async for chunk in response.body_iterator])
                data = json.loads(raw)
                for fn in fns:
                    data = fn(data)
                headers = {k: v for k, v in response.headers.items() if k != "content-length"}
                response = Response(
                    content=json.dumps(data, separators=(",", ":")).encode(),
                    status_code=response.status_code,
                    headers=headers,
                    background=response.background,
                )
            for k, v in deprecation_headers(endpoint).items():
                response.headers[k] = v
        response.headers[VERSION_HEADER] = version
        return response
