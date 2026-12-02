"""The Lanewise client: authentication, retries and response handling."""

from __future__ import annotations

import os
import random
import time
import uuid
from collections.abc import Callable
from typing import Any, Literal, Self

import httpx

from ._api_version import API_VERSION
from ._errors import APIConnectionError, error_for
from ._resources import Resources
from ._version import __version__

DEFAULT_BASE_URL = "http://localhost:8000"
RETRY_STATUSES = {502, 503, 504}


class Lanewise(Resources):
    """A client for the Lanewise API.

        client = Lanewise()  # reads LANEWISE_KEY and LANEWISE_BASE_URL
        page = client.shipments.list_shipments(limit=5)

    Retries: a 429 is always retried after Retry-After (the API refused it without doing
    anything). Network errors and 502/503/504 are retried only when that can't repeat an
    action: GET requests, and requests sent with an Idempotency-Key (label purchases get one
    automatically, kept the same across retries).
    """

    def __init__(
        self,
        api_key: str | None = None,
        *,
        base_url: str | None = None,
        timeout: float = 30.0,
        max_retries: int = 2,
        api_version: str = API_VERSION,
        http_client: httpx.Client | None = None,
    ) -> None:
        key = api_key or os.environ.get("LANEWISE_KEY", "")
        if not key:
            raise ValueError(
                "Pass api_key or set LANEWISE_KEY (create a key in Settings › Developers)"
            )
        self.api_key = key
        self.base_url = (
            base_url or os.environ.get("LANEWISE_BASE_URL") or DEFAULT_BASE_URL
        ).rstrip("/")
        self.max_retries = max_retries
        # Sent on every request, so responses keep the shape this SDK was built for, whatever
        # version the key is pinned to. Pass api_version=... to opt into another one.
        self.api_version = api_version
        self._http = http_client or httpx.Client(timeout=timeout)
        self._sleep: Callable[[float], None] = time.sleep
        super().__init__(self)

    @property
    def test_mode(self) -> bool:
        """True for a test key: only carrier sandboxes, no fees."""
        return self.api_key.startswith("lw_test_")

    def request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json: Any = None,
        idempotency_key: str | None = None,
        idempotent: bool = False,
        expect: Literal["json", "bytes", "none"] = "json",
    ) -> Any:
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Accept": "application/json",
            "User-Agent": f"lanewise-python/{__version__}",
            "Lanewise-Version": self.api_version,
        }
        if idempotent:
            headers["Idempotency-Key"] = idempotency_key or str(uuid.uuid4())
        safe = method in ("GET", "HEAD") or idempotent
        attempt = 0
        while True:
            try:
                response = self._http.request(
                    method, self.base_url + path, params=params, json=json, headers=headers
                )
            except httpx.TransportError as exc:
                if safe and attempt < self.max_retries:
                    self._sleep(_backoff(attempt))
                    attempt += 1
                    continue
                raise APIConnectionError(f"Couldn't reach {self.base_url}: {exc}") from exc
            retry = response.status_code == 429 or (safe and response.status_code in RETRY_STATUSES)
            if retry and attempt < self.max_retries:
                self._sleep(_retry_after(response) or _backoff(attempt))
                attempt += 1
                continue
            break
        if response.status_code >= 400:
            raise error_for(response)
        if expect == "none":
            return None
        if expect == "bytes":
            return response.content
        return response.json()

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()


def _retry_after(response: httpx.Response) -> float:
    try:
        return max(0.0, float(response.headers.get("Retry-After", "")))
    except ValueError:
        return 0.0


def _backoff(attempt: int) -> float:
    return min(8.0, 0.5 * 2**attempt) * (0.75 + random.random() / 2)
