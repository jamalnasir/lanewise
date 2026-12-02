"""Sliding-window rate limiting for sensitive endpoints (sign-in, two-step codes, resets).

REDIS_URL set   -> counts live in Redis, shared by every API instance (production).
REDIS_URL empty -> counts live in this process's memory (tests, quick local runs).

If Redis is unreachable the limiter fails open (logs an error, allows the request): sign-in
availability is preferred over blocking everyone; the error is visible in monitoring.
"""

import logging
import time
import uuid
from collections import defaultdict, deque

from fastapi import HTTPException, Request

log = logging.getLogger("ratelimit")


def _too_many(retry_after: int) -> HTTPException:
    return HTTPException(
        status_code=429,
        detail="Too many attempts. Try again shortly.",
        headers={"Retry-After": str(max(1, retry_after))},
    )


class _MemoryBackend:
    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    async def hit(self, key: str, limit: int, window: float) -> int | None:
        """Record a hit. Returns seconds to wait if the limit is exceeded, else None."""
        now = time.monotonic()
        hits = self._hits[key]
        while hits and now - hits[0] > window:
            hits.popleft()
        if len(hits) >= limit:
            return int(window - (now - hits[0])) + 1
        hits.append(now)
        return None

    def reset(self) -> None:
        self._hits.clear()


# Atomic sliding window on a sorted set: drop old hits, count, then add this hit if allowed.
# Returns -1 when allowed, otherwise milliseconds until the oldest hit leaves the window.
_SLIDING_WINDOW = """
local key, member = KEYS[1], ARGV[4]
local now, window, limit = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
if redis.call('ZCARD', key) >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  return math.floor(tonumber(oldest[2]) + window - now)
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return -1
"""


class _RedisBackend:
    def __init__(self, url: str) -> None:
        import redis.asyncio as redis

        self.client = redis.from_url(url, socket_timeout=2, socket_connect_timeout=2)
        self.script = self.client.register_script(_SLIDING_WINDOW)

    async def hit(self, key: str, limit: int, window: float) -> int | None:
        window_ms = int(window * 1000)
        now_ms = int(time.time() * 1000)
        wait_ms = await self.script(
            keys=[key], args=[now_ms, window_ms, limit, f"{now_ms}-{uuid.uuid4().hex[:8]}"]
        )
        return None if int(wait_ms) < 0 else int(wait_ms) // 1000 + 1


_memory = _MemoryBackend()
_redis: dict[str, _RedisBackend] = {}


def _backend() -> _MemoryBackend | _RedisBackend:
    from app.core.config import get_settings

    url = get_settings().redis_url
    if not url:
        return _memory
    if url not in _redis:
        _redis[url] = _RedisBackend(url)
    return _redis[url]


class RateLimiter:
    def __init__(self, name: str, limit: int, window_seconds: float):
        self.name = name
        self.limit = limit
        self.window = window_seconds

    async def hit(self, key: str) -> None:
        """Count one attempt for `key`; raise 429 if over the limit."""
        backend = _backend()
        full_key = f"lw:rl:{self.name}:{key}"
        try:
            wait = await backend.hit(full_key, self.limit, self.window)
        except Exception:  # Redis down or misconfigured: fail open, but loudly
            log.exception("rate limiter backend failed; allowing request (%s)", self.name)
            return
        if wait is not None:
            raise _too_many(wait)

    def reset(self) -> None:
        """Clear in-memory counts (tests)."""
        _memory.reset()


def client_ip(request: Request) -> str:
    """The caller's address. X-Forwarded-For is honoured only when the direct peer is a
    trusted proxy (the Next.js server, the load balancer); anyone else could forge it."""
    from app.core.config import get_settings

    peer = request.client.host if request.client else "unknown"
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded and peer in get_settings().trusted_proxy_list:
        return forwarded.split(",")[0].strip()[:64]
    return peer


# 10 sign-in attempts per email+IP per 15 minutes; 5 reset emails per hour.
login_limiter = RateLimiter("login", limit=10, window_seconds=15 * 60)
reset_limiter = RateLimiter("reset", limit=5, window_seconds=60 * 60)
# 5 second-factor attempts per account per 10 minutes (a 6-digit code has 1M combinations).
mfa_limiter = RateLimiter("mfa", limit=5, window_seconds=10 * 60)


# ---------------------------------------------------------------- API key quotas


class Quota:
    """Fixed one-minute windows for API keys, so callers get exact X-RateLimit-* headers:
    the limit, what's left in this window and when it resets. Fails open like RateLimiter."""

    def __init__(self, name: str, window_seconds: int = 60):
        self.name = name
        self.window = window_seconds
        self._memory: dict[str, tuple[int, int]] = {}  # key -> (window start, count)

    async def hit(self, key: str) -> tuple[int, int]:
        """Count one request; returns (requests in this window, seconds until it resets)."""
        now = int(time.time())
        start = now - now % self.window
        reset = start + self.window - now
        from app.core.config import get_settings

        url = get_settings().redis_url
        if not url:
            prev_start, count = self._memory.get(key, (start, 0))
            count = count + 1 if prev_start == start else 1
            self._memory[key] = (start, count)
            return count, reset
        backend = _backend()
        assert isinstance(backend, _RedisBackend)
        full_key = f"lw:q:{self.name}:{key}:{start}"
        try:
            async with backend.client.pipeline(transaction=True) as pipe:
                pipe.incr(full_key)
                pipe.expire(full_key, self.window + 5)
                count, _ = await pipe.execute()
        except Exception:
            log.exception("quota backend failed; allowing request (%s)", self.name)
            return 0, reset
        return int(count), reset

    def reset(self) -> None:
        self._memory.clear()


api_quota = Quota("api")
