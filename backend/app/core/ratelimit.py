"""Sliding-window rate limiting for sensitive endpoints (sign-in, password reset).

In-process memory is enough for a single API instance. With several API pods this must move
to Redis (same interface) so limits are shared.
"""

import time
from collections import defaultdict, deque

from fastapi import HTTPException, Request


class RateLimiter:
    def __init__(self, limit: int, window_seconds: float):
        self.limit = limit
        self.window = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def hit(self, key: str) -> None:
        now = time.monotonic()
        hits = self._hits[key]
        while hits and now - hits[0] > self.window:
            hits.popleft()
        if len(hits) >= self.limit:
            retry = int(self.window - (now - hits[0])) + 1
            raise HTTPException(
                status_code=429,
                detail="Too many attempts. Try again shortly.",
                headers={"Retry-After": str(retry)},
            )
        hits.append(now)

    def reset(self) -> None:
        self._hits.clear()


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
login_limiter = RateLimiter(limit=10, window_seconds=15 * 60)
reset_limiter = RateLimiter(limit=5, window_seconds=60 * 60)
# 5 second-factor attempts per account per 10 minutes (a 6-digit code has 1M combinations).
mfa_limiter = RateLimiter(limit=5, window_seconds=10 * 60)
