"""Per-key API usage: X-RateLimit-* headers on every API-key response, and daily counts.

Only requests made with an API key are counted (people using the web app are not). Counting
never fails a request: if the write fails it is logged and the response goes out anyway.
"""

import logging
import uuid
from datetime import UTC, date, datetime, timedelta

from fastapi import FastAPI, Request
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import control_sessionmaker
from app.modules.identity.models import ApiKeyUsage

log = logging.getLogger("api_usage")

USAGE_DAYS = 14


def today() -> date:
    return datetime.now(UTC).date()


async def record(key_id: uuid.UUID, status_code: int) -> None:
    error = 1 if status_code >= 400 else 0
    limited = 1 if status_code == 429 else 0
    values = {
        "requests": ApiKeyUsage.requests + 1,
        "errors": ApiKeyUsage.errors + error,
        "limited": ApiKeyUsage.limited + limited,
    }
    day = today()
    async with control_sessionmaker()() as session:
        for _ in range(2):  # insert the day's row, or update it if another request just did
            result = await session.execute(
                update(ApiKeyUsage)
                .where(ApiKeyUsage.key_id == key_id, ApiKeyUsage.day == day)
                .values(**values)
            )
            if result.rowcount:
                await session.commit()
                return
            session.add(
                ApiKeyUsage(key_id=key_id, day=day, requests=1, errors=error, limited=limited)
            )
            try:
                await session.commit()
                return
            except IntegrityError:
                await session.rollback()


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
        response = await call_next(request)
        key_id = getattr(request.state, "api_key_id", None)
        if key_id is None:
            return response
        limit, remaining, reset = getattr(request.state, "rate_limit", (0, 0, 0))
        response.headers["X-RateLimit-Limit"] = str(limit)
        response.headers["X-RateLimit-Remaining"] = str(remaining)
        response.headers["X-RateLimit-Reset"] = str(reset)
        try:
            await record(key_id, response.status_code)
        except Exception:
            log.exception("couldn't record API usage for key %s", key_id)
        return response
