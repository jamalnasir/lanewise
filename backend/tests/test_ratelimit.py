"""Rate limiter: in-memory backend always; Redis backend when TEST_REDIS_URL is set
(e.g. redis://localhost:6379/15). CI runs both."""

import os
import uuid

import pytest
from fastapi import HTTPException

from app.core.config import get_settings
from app.core.ratelimit import RateLimiter

TEST_REDIS_URL = os.environ.get("TEST_REDIS_URL", "")


async def _exhaust(limiter: RateLimiter, key: str) -> list[int]:
    statuses = []
    for _ in range(limiter.limit + 2):
        try:
            await limiter.hit(key)
            statuses.append(200)
        except HTTPException as exc:
            statuses.append(exc.status_code)
            assert int(exc.headers["Retry-After"]) >= 1
    return statuses


async def test_memory_backend_limits():
    limiter = RateLimiter(f"t-{uuid.uuid4().hex[:6]}", limit=3, window_seconds=60)
    assert await _exhaust(limiter, "k") == [200, 200, 200, 429, 429]
    # Different keys are counted separately.
    await limiter.hit("other")


@pytest.mark.skipif(not TEST_REDIS_URL, reason="set TEST_REDIS_URL to test the Redis backend")
async def test_redis_backend_is_shared(monkeypatch):
    monkeypatch.setenv("REDIS_URL", TEST_REDIS_URL)
    get_settings.cache_clear()
    name = f"t-{uuid.uuid4().hex[:6]}"
    a = RateLimiter(name, limit=3, window_seconds=60)
    b = RateLimiter(name, limit=3, window_seconds=60)  # e.g. another API instance
    await a.hit("k")
    await b.hit("k")
    await a.hit("k")
    with pytest.raises(HTTPException) as exc:
        await b.hit("k")  # the 4th hit is refused no matter which instance takes it
    assert exc.value.status_code == 429


async def test_unreachable_redis_fails_open(monkeypatch):
    monkeypatch.setenv("REDIS_URL", "redis://127.0.0.1:1/0")  # nothing listens on port 1
    get_settings.cache_clear()
    limiter = RateLimiter(f"t-{uuid.uuid4().hex[:6]}", limit=1, window_seconds=60)
    for _ in range(3):
        await limiter.hit("k")  # allowed (and logged), never a 500
