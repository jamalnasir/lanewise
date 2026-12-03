"""API fuzzing with Schemathesis: every endpoint an API key can call gets requests generated
from the OpenAPI contract (valid and invalid), and every answer is checked against it.

    pytest -m fuzz                              (about 100 examples per endpoint)
    FUZZ_EXAMPLES=500 pytest -m fuzz             (deeper)
    pytest -m fuzz -k "shipments"                (one area)

Each endpoint runs against a fresh company (throwaway databases, like every test here), with a
read-and-write test API key, so nothing real is touched: no live carriers, Stripe, stores or
AI providers. Generation is derandomized, so a run is repeatable and a failure reproduces.

Hypothesis is synchronous and the app's test databases live on pytest's event loop, so the
generator runs in a worker thread and each request is sent back to the loop with our usual
in-process client.
"""

import asyncio
import os

import pytest
import schemathesis
from httpx import ASGITransport, AsyncClient
from hypothesis import HealthCheck, Phase, given, settings
from schemathesis import checks

from app.core.config import get_settings
from app.entrypoints.api import create_app
from app.scripts.export_api_reference import build

pytestmark = pytest.mark.fuzz

EXAMPLES = int(os.environ.get("FUZZ_EXAMPLES", "100"))

# Endpoints an API key may call (the public reference), minus areas that would leave the
# process: the AI assistant asks a language model.
SKIP_TAGS = {"ai"}
ENDPOINTS = sorted(
    (e["method"], e["path"])
    for e in build()["endpoints"]
    if e["tag"] not in SKIP_TAGS and e["access"] != "device"  # sensors' own keys: see test_iot
)

CHECKS = [
    checks.not_a_server_error,  # no 5xx, whatever the input
    checks.response_schema_conformance,  # bodies match the documented schema
    checks.content_type_conformance,  # documented content types
    checks.negative_data_rejection,  # invalid input is refused with a 4xx
]

_schema = None


def operation(method: str, path: str):
    global _schema
    if _schema is None:
        _schema = schemathesis.openapi.from_dict(create_app().openapi())
    return _schema[path][method]


@pytest.mark.parametrize(("method", "path"), ENDPOINTS, ids=[f"{m} {p}" for m, p in ENDPOINTS])
async def test_endpoint(method: str, path: str, client: AsyncClient, monkeypatch):
    monkeypatch.setenv("API_TEST_RATE_LIMIT", "100000")  # fuzzing is fast on purpose
    get_settings.cache_clear()
    made = await client.post(
        "/v1/api-keys", json={"name": "Fuzz", "access": "write", "mode": "test"}
    )
    key = made.json()["secret"]
    loop = asyncio.get_running_loop()
    op = operation(method, path)

    async with AsyncClient(
        transport=ASGITransport(app=create_app()), base_url="http://test"
    ) as http:

        def send(case) -> None:
            kwargs = case.as_transport_kwargs(
                base_url="http://test", headers={"Authorization": f"Bearer {key}"}
            )
            kwargs.pop("cookies", None)
            future = asyncio.run_coroutine_threadsafe(http.request(**kwargs), loop)
            response = future.result(timeout=60)
            case.validate_response(response, checks=CHECKS, transport_kwargs=kwargs)

        @settings(
            max_examples=EXAMPLES,
            deadline=None,
            derandomize=True,
            database=None,
            suppress_health_check=list(HealthCheck),
            phases=[Phase.explicit, Phase.generate, Phase.target, Phase.shrink],
        )
        @given(case=op.as_strategy())
        def run(case) -> None:
            send(case)

        await asyncio.to_thread(run)
    get_settings.cache_clear()
