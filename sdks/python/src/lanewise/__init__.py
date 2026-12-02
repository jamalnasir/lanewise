"""Lanewise API client for Python.

from lanewise import Lanewise

client = Lanewise()  # LANEWISE_KEY and LANEWISE_BASE_URL from the environment
for s in client.shipments.list_shipments(limit=5)["items"]:
    print(s["number"], s["status"])
"""

from . import webhooks
from ._api_version import API_VERSION
from ._base import NOT_GIVEN, NotGiven
from ._client import Lanewise
from ._errors import (
    APIConnectionError,
    APIStatusError,
    AuthenticationError,
    BadRequestError,
    ConflictError,
    InternalServerError,
    LanewiseError,
    NotFoundError,
    PaymentRequiredError,
    PermissionDeniedError,
    RateLimitError,
    ValidationError,
)
from ._version import __version__

__all__ = [
    "API_VERSION",
    "NOT_GIVEN",
    "APIConnectionError",
    "APIStatusError",
    "AuthenticationError",
    "BadRequestError",
    "ConflictError",
    "InternalServerError",
    "Lanewise",
    "LanewiseError",
    "NotFoundError",
    "NotGiven",
    "PaymentRequiredError",
    "PermissionDeniedError",
    "RateLimitError",
    "ValidationError",
    "__version__",
    "webhooks",
]
