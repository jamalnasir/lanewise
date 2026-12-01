"""AI agents: rules engine, LLM engine (providers faked over HTTP), fallbacks, approvals."""

import json
import re
from datetime import UTC, datetime, timedelta

import httpx
import httpx2
import pytest
from httpx import AsyncClient

from app.core.email import get_dev_mailbox
from app.modules.ai import providers
from app.modules.ai.providers import LLMConfig, LLMError
from tests.conftest import shipment_payload


class FakeLLM:
    """Answers like the Anthropic Messages API, OpenAI chat completions, or Gemini."""

    def __init__(self, status: int = 200, pick: str = "first"):
        self.status = status
        self.pick = pick
        self.requests: list[httpx.Request] = []

    def answer(self, system: str, prompt: str) -> str:
        if "connection test" in system:
            return "OK"
        if "Available drivers" in prompt:
            ids = re.findall(r'"driver_id": "([0-9a-f-]+)"', prompt)
            chosen = ids[0] if self.pick == "first" else "not-a-real-driver"
            return json.dumps(
                {"driver_id": chosen, "title": "LLM pick", "body": "Closest driver with a truck."}
            )
        if "email to a customer" in prompt:
            return '```json\n{"subject": "About your delivery", "body": "Hi Laura, sorry!"}\n```'
        if "shift briefing" in prompt:
            return json.dumps({"body": "Busy shift. Start with the failed delivery."})
        return json.dumps({"title": "Fleet note", "body": "Book it in."})

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.status != 200:
            return httpx.Response(self.status, json={"error": {"message": "invalid x-api-key"}})
        body = json.loads(request.content)
        if request.url.host == "generativelanguage.googleapis.com":
            text = self.answer(
                body["systemInstruction"]["parts"][0]["text"],
                body["contents"][0]["parts"][0]["text"],
            )
            return httpx.Response(
                200,
                json={
                    "candidates": [{"content": {"parts": [{"text": text}]}}],
                    "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 2},
                },
            )
        text = self.answer(body["messages"][0]["content"], body["messages"][1]["content"])
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"role": "assistant", "content": text}}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 2},
            },
        )

    def anthropic_handler(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        if self.status != 200:
            return httpx2.Response(
                self.status,
                json={
                    "type": "error",
                    "error": {"type": "authentication_error", "message": "invalid x-api-key"},
                },
            )
        body = json.loads(request.content)
        text = self.answer(body["system"], body["messages"][0]["content"])
        return httpx2.Response(
            200,
            json={
                "id": "msg_test",
                "type": "message",
                "role": "assistant",
                "model": body["model"],
                "content": [{"type": "text", "text": text}],
                "stop_reason": "end_turn",
                "stop_sequence": None,
                "usage": {"input_tokens": 120, "output_tokens": 30},
            },
        )


@pytest.fixture
def llm(monkeypatch) -> FakeLLM:
    fake = FakeLLM()
    monkeypatch.setattr(
        providers, "HTTP", httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))
    )
    monkeypatch.setattr(
        providers,
        "ANTHROPIC_HTTP",
        httpx2.AsyncClient(transport=httpx2.MockTransport(fake.anthropic_handler)),
    )
    return fake


async def _unassigned_load(client: AsyncClient, customer_id: str) -> dict:
    start = datetime.now(UTC) + timedelta(hours=3)
    body = shipment_payload(customer_id)
    body["pickup"]["window_start"] = start.isoformat()
    body["pickup"]["window_end"] = (start + timedelta(hours=1)).isoformat()
    body["delivery"]["window_start"] = (start + timedelta(hours=4)).isoformat()
    body["delivery"]["window_end"] = (start + timedelta(hours=6)).isoformat()
    s = (await client.post("/v1/shipments", json=body)).json()
    assert s["status"] == "booked"
    return s


async def _driver(client: AsyncClient, name: str, **kw) -> dict:
    body = {"name": name, "skip_onboarding": True, **kw}
    return (await client.post("/v1/drivers", json=body)).json()


async def test_rules_engine_suggests_and_approval_assigns(client: AsyncClient, customer_id: str):
    s = await _unassigned_load(client, customer_id)
    v = (await client.post("/v1/vehicles", json={"code": "V-7", "kind": "Day cab"})).json()
    await _driver(client, "Far Away", home_base="Fresno")
    near = await _driver(client, "Ana Local", home_base="Oakland", vehicle_id=v["id"])

    settings = (await client.get("/v1/ai/settings")).json()
    assert settings["engine"] == "rules" and settings["has_key"] is False
    assert {p["id"] for p in settings["providers"]} == {
        "anthropic",
        "openai",
        "gemini",
        "openai_compatible",
    }

    run = (await client.post("/v1/agents/run")).json()
    assert run["created"] >= 1 and run["llm_calls"] == 0
    items = (await client.get("/v1/agents/suggestions", params={"agent": "dispatch"})).json()
    sug = items["items"][0]
    assert sug["engine"] == "rules" and sug["ref"] == s["number"]
    assert sug["action"] == {
        "type": "assign_driver",
        "shipment_id": s["id"],
        "driver_id": near["id"],
        "vehicle_id": v["id"],
    }
    assert "Ana Local" in sug["title"] and "based in Oakland" in sug["body"]

    # Same situation, no repeat.
    assert (await client.post("/v1/agents/run", params={"agent": "dispatch"})).json()[
        "created"
    ] == 0

    ok = await client.post(f"/v1/agents/suggestions/{sug['id']}/approve")
    assert ok.status_code == 200, ok.text
    assert ok.json()["status"] == "approved" and ok.json()["resolved_by"] == "Test Owner"
    shipment = (await client.get(f"/v1/shipments/{s['id']}")).json()
    assert shipment["status"] == "assigned" and shipment["driver_id"] == near["id"]
    again = await client.post(f"/v1/agents/suggestions/{sug['id']}/approve")
    assert again.status_code == 400

    agents = (await client.get("/v1/agents")).json()
    dispatch = next(a for a in agents["agents"] if a["id"] == "dispatch")
    assert dispatch["approved_7d"] == 1 and dispatch["engine"] == "rules"


async def test_llm_engine_with_claude(client: AsyncClient, customer_id: str, llm: FakeLLM):
    s = await _unassigned_load(client, customer_id)
    d = await _driver(client, "Ana Local", home_base="Oakland")
    resp = await client.put(
        "/v1/ai/settings",
        json={
            "engine": "llm",
            "provider": "anthropic",
            "model": "claude-opus-5-5",
            "api_key": "sk-ant-test-key-1234",
            "agents": {"fleet": {"enabled": False}, "briefing": {"engine": "rules"}},
        },
    )
    assert resp.status_code == 200, resp.text
    out = resp.json()
    assert out["engine"] == "llm" and out["has_key"] and out["key_hint"] == "1234"
    assert "sk-ant-test-key-1234" not in resp.text
    first = llm.requests[0]  # the connection test
    assert "sk-ant-test-key-1234" in first.headers["authorization"]
    sent = json.loads(first.content)
    assert sent["model"] == "claude-opus-5-5" and sent["output_config"] == {"effort": "low"}
    assert sent["fallbacks"] == "default"
    assert "server-side-fallback-2026-07-01" in first.headers["anthropic-beta"]

    run = (await client.post("/v1/agents/run")).json()
    assert run["llm_calls"] >= 1 and run["fallbacks"] == 0, run
    sug = (await client.get("/v1/agents/suggestions", params={"agent": "dispatch"})).json()[
        "items"
    ][0]
    assert sug["engine"] == "llm" and sug["model"] == "claude-opus-5-5"
    assert sug["action"]["driver_id"] == d["id"] and sug["ref"] == s["number"]
    # The model's title didn't name the driver, so the clear one is kept.
    assert sug["title"] == f"Assign Ana Local to {s['number']}"
    assert sug["body"] == "Closest driver with a truck."
    usage = (await client.get("/v1/ai/settings")).json()["usage"]
    assert usage["llm_calls"] == 1 and usage["input_tokens"] == 120  # tests aren't counted


async def test_bad_llm_answer_falls_back_to_rules(
    client: AsyncClient, customer_id: str, llm: FakeLLM
):
    await _unassigned_load(client, customer_id)
    await _driver(client, "Ana Local")
    await client.put(
        "/v1/ai/settings",
        json={
            "engine": "llm",
            "provider": "anthropic",
            "model": "claude-haiku-5-5",
            "api_key": "k-9999",
        },
    )
    sent = json.loads(llm.requests[0].content)
    assert "fallbacks" not in sent  # only on models that support it
    llm.pick = "invalid"
    run = (await client.post("/v1/agents/run", params={"agent": "dispatch"})).json()
    assert run["fallbacks"] == 1
    sug = (await client.get("/v1/agents/suggestions", params={"agent": "dispatch"})).json()[
        "items"
    ][0]
    assert sug["engine"] == "rules_fallback"
    assert "isn't available" in sug["note"] and sug["action"]["type"] == "assign_driver"


async def test_rejected_key_is_not_saved(client: AsyncClient, llm: FakeLLM):
    llm.status = 401
    resp = await client.put(
        "/v1/ai/settings",
        json={
            "engine": "llm",
            "provider": "anthropic",
            "model": "claude-opus-5-5",
            "api_key": "bad",
        },
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["message"] == "Anthropic rejected the API key"
    after = (await client.get("/v1/ai/settings")).json()
    assert after["engine"] == "rules" and after["has_key"] is False
    test = (await client.post("/v1/ai/settings/test", json={"api_key": "bad"})).json()
    assert test == {"ok": False, "message": "Anthropic rejected the API key", "latency_ms": 0}
    # The LLM engine needs a working setup.
    no_key = await client.put(
        "/v1/ai/settings",
        json={"engine": "llm", "provider": "anthropic", "model": "claude-opus-5-5"},
    )
    assert no_key.status_code == 400 and "no API key" in no_key.json()["error"]["message"]


async def test_customer_email_is_reviewed_then_sent(client: AsyncClient, llm: FakeLLM):
    c = (
        await client.post(
            "/v1/customers",
            json={
                "name": "Harbor Goods",
                "contacts": [
                    {"name": "Laura Bennett", "email": "laura@harbor.example", "is_primary": True}
                ],
            },
        )
    ).json()
    s = (await client.post("/v1/shipments", json=shipment_payload(c["id"]))).json()
    for st in ("assigned", "picked_up", "failed"):
        await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
    await client.put(
        "/v1/ai/settings",
        json={
            "engine": "rules",
            "provider": "openai_compatible",
            "model": "llama3.1",
            "base_url": "http://ollama.test:11434/v1",
            "agents": {"customer": {"engine": "llm"}},
        },
    )
    assert llm.requests[0].url == "http://ollama.test:11434/v1/chat/completions"
    await client.post("/v1/agents/run", params={"agent": "customer"})
    sug = (await client.get("/v1/agents/suggestions", params={"agent": "customer"})).json()[
        "items"
    ][0]
    assert sug["engine"] == "llm" and sug["action"]["subject"] == "About your delivery"
    assert sug["body"] == "Hi Laura, sorry!" and sug["action"]["to"] == "laura@harbor.example"
    ok = await client.post(
        f"/v1/agents/suggestions/{sug['id']}/approve", json={"body": "Hi Laura, edited."}
    )
    assert ok.status_code == 200, ok.text
    mail = get_dev_mailbox().messages[-1]
    assert mail.to == "laura@harbor.example" and mail.text == "Hi Laura, edited."
    assert mail.subject == "About your delivery"


async def test_fleet_agent_books_vehicle_in(client: AsyncClient):
    overdue = (datetime.now(UTC) - timedelta(days=2)).date().isoformat()
    v = (await client.post("/v1/vehicles", json={"code": "V-3", "next_service_on": overdue})).json()
    await client.post("/v1/agents/run", params={"agent": "fleet"})
    sug = (await client.get("/v1/agents/suggestions", params={"agent": "fleet"})).json()["items"][0]
    assert sug["kind"] == "vehicle_in_shop" and "overdue" in sug["body"]
    assert (await client.post(f"/v1/agents/suggestions/{sug['id']}/approve")).status_code == 200
    assert (await client.get(f"/v1/vehicles/{v['id']}")).json()["status"] == "in_shop"
    # The situation is gone; nothing new, and dismissing works on other suggestions.
    run = (await client.post("/v1/agents/run", params={"agent": "fleet"})).json()
    assert run["created"] == 0


async def test_rest_providers():
    fake = FakeLLM()
    providers.HTTP = httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))
    try:
        r = await providers.verify(LLMConfig("gemini", "gemini-x", "g-key"))
        assert r.text == "OK" and r.input_tokens == 10
        assert fake.requests[-1].headers["x-goog-api-key"] == "g-key"
        assert fake.requests[-1].url.path == "/v1beta/models/gemini-x:generateContent"
        r = await providers.verify(LLMConfig("openai", "some-model", "o-key"))
        sent = json.loads(fake.requests[-1].content)
        assert r.text == "OK" and sent["max_completion_tokens"] == providers.MAX_TOKENS
        assert fake.requests[-1].headers["authorization"] == "Bearer o-key"
        with pytest.raises(LLMError, match="Enter an OpenAI API key"):
            await providers.verify(LLMConfig("openai", "some-model"))
        fake.status = 404
        with pytest.raises(LLMError, match="doesn't have a model called nope"):
            await providers.verify(LLMConfig("openai", "nope", "o-key"))
    finally:
        providers.HTTP = None
    assert providers.parse_json('Sure! {"a": 1}') == {"a": 1}
