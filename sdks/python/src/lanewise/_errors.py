"""Errors raised by the client. Every API error carries the HTTP status, Lanewise's error code
and message, and the Lanewise-Request-Id to look the call up in Settings › Developers."""

from __future__ import annotations

from typing import Any

import httpx


class LanewiseError(Exception):
    """Base class for everything this library raises."""


class APIConnectionError(LanewiseError):
    """The API couldn't be reached (DNS, refused connection, timeout)."""


class APIStatusError(LanewiseError):
    """The API answered with a 4xx or 5xx status."""

    def __init__(self, message: str, *, status: int, code: str, request_id: str, body: Any) -> None:
        super().__init__(
            f"{status} {code}: {message}" + (f" (request {request_id})" if request_id else "")
        )
        self.message = message
        self.status = status
        self.code = code
        self.request_id = request_id
        self.body = body


class BadRequestError(APIStatusError):
    """400: the request can't be done as asked."""


class AuthenticationError(APIStatusError):
    """401: no key, or the key is unknown or revoked."""


class PaymentRequiredError(APIStatusError):
    """402: the company's Lanewise credit can't pay the label fee."""


class PermissionDeniedError(APIStatusError):
    """403: the key's access doesn't allow this, or a test key tried a live carrier."""


class NotFoundError(APIStatusError):
    """404: not found in this company."""


class ConflictError(APIStatusError):
    """409: conflicts with the current state."""


class ValidationError(APIStatusError):
    """422: the body or query failed validation (or the state change isn't allowed)."""


class RateLimitError(APIStatusError):
    """429: over the key's rate limit, after the client's own retries."""


class InternalServerError(APIStatusError):
    """5xx: Lanewise or a carrier failed."""


_BY_STATUS: dict[int, type[APIStatusError]] = {
    400: BadRequestError,
    401: AuthenticationError,
    402: PaymentRequiredError,
    403: PermissionDeniedError,
    404: NotFoundError,
    409: ConflictError,
    422: ValidationError,
    429: RateLimitError,
}


def error_for(response: httpx.Response) -> APIStatusError:
    try:
        data: Any = response.json()
    except ValueError:
        data = response.text
    code, message = "http_error", response.reason_phrase or "error"
    if isinstance(data, dict):
        err = data.get("error")
        detail = data.get("detail")
        if isinstance(err, dict):
            code = str(err.get("code", code))
            message = str(err.get("message", message))
        elif isinstance(detail, str):
            message = detail
        elif isinstance(detail, list):
            code = "validation_error"
            message = "; ".join(
                f"{'.'.join(str(x) for x in d.get('loc', []))}: {d.get('msg', '')}"
                for d in detail
                if isinstance(d, dict)
            )
    cls = _BY_STATUS.get(response.status_code)
    if cls is None:
        cls = InternalServerError if response.status_code >= 500 else APIStatusError
    return cls(
        message,
        status=response.status_code,
        code=code,
        request_id=response.headers.get("Lanewise-Request-Id", ""),
        body=data,
    )
