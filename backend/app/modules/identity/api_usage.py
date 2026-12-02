"""Per-key API usage: X-RateLimit-* headers, daily counts and the request log.

Only requests made with an API key are counted and logged (people using the web app are not).
Each gets a `Lanewise-Request-Id` header that matches its row in the request log, so a
developer can quote it. The log keeps method, path, query, status, timing, caller IP and user
agent, and for errors the message: never request or response bodies. Rows older than
REQUEST_LOG_DAYS are deleted by the worker. Recording never fails a request: if the write
fails it is logged and the response goes out anyway.
"""

import json
import logging
import time
import uuid
from datetime import UTC, date, datetime, timedelta

from fastapi import FastAPI, Request
from fastapi.responses import Response
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import versioning
from app.core.db import control_sessionmaker, utcnow
from app.core.ratelimit import client_ip
from app.modules.identity.models import ApiKeyUsage, ApiRequest

log = logging.getLogger("api_usage")

USAGE_DAYS = 14
REQUEST_LOG_DAYS = 30
REQUEST_ID_HEADER = "Lanewise-Request-Id"


def today() -> date:
    return datetime.now(UTC).date()


def error_message(body: bytes) -> str:
    """The human message from an error body: {"error": {"message"}} or {"detail": ...}."""
    try:
        data = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return body[:300].decode("utf-8", "replace")
    if isinstance(data, dict):
        if isinstance(data.get("error"), dict):
            return str(data["error"].get("message", ""))[:300]
        detail = data.get("detail")
        if isinstance(detail, str):
            return detail[:300]
        if isinstance(detail, list):  # validation errors: "query.limit: Input should be ..."
            parts = []
            for d in detail[:3]:
                if isinstance(d, dict):
                    where = ".".join(str(x) for x in d.get("loc", []))
                    parts.append(f"{where}: {d.get('msg', '')}")
            return "; ".join(parts)[:300]
    return ""


async def _count(session: AsyncSession, key_id: uuid.UUID, status_code: int) -> None:
    error = 1 if status_code >= 400 else 0
    limited = 1 if status_code == 429 else 0
    values = {
        "requests": ApiKeyUsage.requests + 1,
        "errors": ApiKeyUsage.errors + error,
        "limited": ApiKeyUsage.limited + limited,
    }
    day = today()
    for _ in range(2):  # insert the day's row, or update it if another request just did
        result = await session.execute(
            update(ApiKeyUsage)
            .where(ApiKeyUsage.key_id == key_id, ApiKeyUsage.day == day)
            .values(**values)
        )
        if result.rowcount:
            await session.commit()
            return
        session.add(ApiKeyUsage(key_id=key_id, day=day, requests=1, errors=error, limited=limited))
        try:
            await session.commit()
            return
        except IntegrityError:
            await session.rollback()


async def record(key_id: uuid.UUID, status_code: int, entry: ApiRequest | None = None) -> None:
    async with control_sessionmaker()() as session:
        if entry is not None:
            session.add(entry)
            await session.commit()
        await _count(session, key_id, status_code)


async def prune_request_log(days: int = REQUEST_LOG_DAYS) -> int:
    async with control_sessionmaker()() as session:
        result = await session.execute(
            delete(ApiRequest).where(ApiRequest.created_at < utcnow() - timedelta(days=days))
        )
        await session.commit()
        return result.rowcount or 0


async def usage_by_key(
    control: AsyncSession, key_ids: list[uuid.UUID], days: int = USAGE_DAYS
) -> dict[uuid.UUID, list[ApiKeyUsage]]:
    if not key_ids:
        return {}
    since = today() - timedelta(days=days - 1)
    rows = await control.scalars(
        select(ApiKeyUsage).where(ApiKeyUsage.key_id.in_(key_ids), ApiKeyUsage.day >= since)
    )
    out: dict[uuid.UUID, list[ApiKeyUsage]] = {k: [] for k in key_ids}
    for r in rows:
        out[r.key_id].append(r)
    return out


def install(app: FastAPI) -> None:
    @app.middleware("http")
    async def api_key_usage(request: Request, call_next):
        started = time.perf_counter()
        response = await call_next(request)
        key_id = getattr(request.state, "api_key_id", None)
        if key_id is None:
            return response
        elapsed = int((time.perf_counter() - started) * 1000)
        error = ""
        if response.status_code >= 400:  # error bodies are small: read the message, then resend
            body = b"".join([chunk async for chunk in response.body_iterator])
            error = error_message(body)
            response = Response(
                content=body,
                status_code=response.status_code,
                headers=dict(response.headers),
                background=response.background,
            )
        request_id = uuid.uuid4().hex
        limit, remaining, reset = getattr(request.state, "rate_limit", (0, 0, 0))
        response.headers["X-RateLimit-Limit"] = str(limit)
        response.headers["X-RateLimit-Remaining"] = str(remaining)
        response.headers["X-RateLimit-Reset"] = str(reset)
        response.headers[REQUEST_ID_HEADER] = request_id
        entry = ApiRequest(
            key_id=key_id,
            tenant_id=request.state.api_tenant_id,
            request_id=request_id,
            method=request.method[:8],
            path=request.url.path[:300],
            query=request.url.query[:500],
            status=response.status_code,
            duration_ms=elapsed,
            ip=client_ip(request)[:64],
            user_agent=request.headers.get("user-agent", "")[:200],
            error=error,
            api_version=getattr(request.state, "api_version", None) or versioning.latest(),
            deprecated=(versioning.endpoint_of(request.scope) or "") in versioning.DEPRECATIONS,
        )
        try:
            await record(key_id, response.status_code, entry)
        except Exception:
            log.exception("couldn't record API usage for key %s", key_id)
        return response
