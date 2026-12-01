"""LLM provider clients behind one small interface: `complete(cfg, system, prompt) -> LLMReply`.

Claude goes through the official Anthropic SDK. OpenAI, Gemini and OpenAI-compatible servers
(Ollama, Azure OpenAI, Mistral, Groq, vLLM...) are called over their REST APIs with httpx.
Every failure becomes an `LLMError` with a message a person can act on; callers fall back to
the rules engine.
"""

import json
import re
from dataclasses import dataclass
from typing import Any

import anthropic
import httpx

from app.modules.ai.models import Provider

# Tests replace these with clients on a fake provider. The Anthropic SDK runs on httpx2.
HTTP: httpx.AsyncClient | None = None
ANTHROPIC_HTTP: Any = None
TIMEOUT = 60.0
MAX_TOKENS = 4000  # Claude's thinking counts toward this; the replies themselves are short

ANTHROPIC_MODELS = [
    {"id": "claude-opus-5-5", "label": "Claude Opus 5.5", "note": "Most capable Opus (default)"},
    {"id": "claude-sonnet-5-5", "label": "Claude Sonnet 5.5", "note": "Fast and capable"},
    {"id": "claude-haiku-5-5", "label": "Claude Haiku 5.5", "note": "Fastest, lowest cost"},
    {"id": "claude-fable-5-2", "label": "Claude Fable 5.2", "note": "Most capable, highest cost"},
]
DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5"
# Models that accept server-side refusal fallbacks ("default" routes by refusal category).
FALLBACK_MODELS = {"claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2"}

PROVIDERS: list[dict[str, Any]] = [
    {
        "id": Provider.ANTHROPIC.value,
        "label": "Anthropic Claude",
        "models": ANTHROPIC_MODELS,
        "needs_key": True,
        "needs_base_url": False,
        "help": "Create a key at console.anthropic.com under API keys.",
    },
    {
        "id": Provider.OPENAI.value,
        "label": "OpenAI",
        "models": [],
        "needs_key": True,
        "needs_base_url": False,
        "help": "Create a key at platform.openai.com under API keys. "
        "Enter the model name exactly as OpenAI lists it.",
    },
    {
        "id": Provider.GEMINI.value,
        "label": "Google Gemini",
        "models": [],
        "needs_key": True,
        "needs_base_url": False,
        "help": "Create a key in Google AI Studio. "
        "Enter the model name exactly as Google lists it.",
    },
    {
        "id": Provider.OPENAI_COMPATIBLE.value,
        "label": "OpenAI-compatible",
        "models": [],
        "needs_key": False,
        "needs_base_url": True,
        "help": "Any server with an OpenAI-style /chat/completions endpoint: Ollama "
        "(http://host:11434/v1), Azure OpenAI, Mistral, Groq, vLLM. The key is optional.",
    },
]


class LLMError(Exception):
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


@dataclass(frozen=True)
class LLMConfig:
    provider: str
    model: str
    api_key: str = ""
    base_url: str = ""


@dataclass(frozen=True)
class LLMReply:
    text: str
    input_tokens: int = 0
    output_tokens: int = 0


async def complete(cfg: LLMConfig, system: str, prompt: str) -> LLMReply:
    if not cfg.model:
        raise LLMError("Choose a model first")
    match cfg.provider:
        case Provider.ANTHROPIC:
            return await _anthropic(cfg, system, prompt)
        case Provider.OPENAI:
            return await _openai(cfg, "https://api.openai.com/v1", system, prompt, official=True)
        case Provider.OPENAI_COMPATIBLE:
            if not cfg.base_url:
                raise LLMError("Enter the server's base URL")
            return await _openai(cfg, cfg.base_url, system, prompt, official=False)
        case Provider.GEMINI:
            return await _gemini(cfg, system, prompt)
    raise LLMError(f"Unknown provider {cfg.provider}")


async def verify(cfg: LLMConfig) -> LLMReply:
    """A tiny request that proves the key, model and endpoint work."""
    return await complete(cfg, "You are a connection test.", "Reply with the single word OK.")


def parse_json(text: str) -> dict[str, Any]:
    """The first JSON object in a reply (models sometimes wrap it in prose or a code fence)."""
    match = re.search(r"\{.*\}", text, re.DOTALL)
    if not match:
        raise LLMError("The model didn't return JSON")
    try:
        value = json.loads(match.group(0))
    except json.JSONDecodeError as exc:
        raise LLMError("The model returned malformed JSON") from exc
    if not isinstance(value, dict):
        raise LLMError("The model didn't return a JSON object")
    return value


# ---------------------------------------------------------------- Anthropic (official SDK)


async def _anthropic(cfg: LLMConfig, system: str, prompt: str) -> LLMReply:
    if not cfg.api_key:
        raise LLMError("Enter an Anthropic API key")
    client = anthropic.AsyncAnthropic(
        api_key=cfg.api_key, http_client=ANTHROPIC_HTTP, timeout=TIMEOUT, max_retries=1
    )
    request: dict[str, Any] = {
        "model": cfg.model,
        "max_tokens": MAX_TOKENS,
        "system": system,
        "messages": [{"role": "user", "content": prompt}],
        "output_config": {"effort": "low"},  # short, well-specified writing tasks
    }
    try:
        if cfg.model in FALLBACK_MODELS:
            # On a policy decline the API re-runs the request on a fallback model.
            resp = await client.beta.messages.create(
                **request, betas=["server-side-fallback-2026-07-01"], fallbacks="default"
            )
        else:
            resp = await client.messages.create(**request)
    except anthropic.AuthenticationError as exc:
        raise LLMError("Anthropic rejected the API key") from exc
    except anthropic.PermissionDeniedError as exc:
        raise LLMError("This API key can't use that model") from exc
    except anthropic.NotFoundError as exc:
        raise LLMError(f"Anthropic doesn't have a model called {cfg.model}") from exc
    except anthropic.RateLimitError as exc:
        raise LLMError("Anthropic rate limit reached; try again shortly") from exc
    except anthropic.APIStatusError as exc:
        raise LLMError(f"Anthropic error {exc.status_code}: {exc.message}"[:300]) from exc
    except anthropic.APIConnectionError as exc:
        raise LLMError("Couldn't reach the Anthropic API") from exc
    if resp.stop_reason == "refusal":
        raise LLMError("The model declined this request")
    text = "".join(b.text for b in resp.content if b.type == "text").strip()
    if not text:
        raise LLMError("The model returned no text")
    return LLMReply(text, resp.usage.input_tokens, resp.usage.output_tokens)


# ---------------------------------------------------------------- REST providers


def _error_text(resp: httpx.Response) -> str:
    try:
        body = resp.json()
    except ValueError:
        return resp.text[:200]
    err = body.get("error") if isinstance(body, dict) else None
    if isinstance(err, dict):
        return str(err.get("message") or err)[:200]
    return str(err or body)[:200]


async def _post(
    label: str, url: str, headers: dict[str, str], payload: dict[str, Any], model: str
) -> dict[str, Any]:
    who = label[:1].upper() + label[1:]  # at the start of a sentence
    http = HTTP or httpx.AsyncClient(timeout=TIMEOUT)
    try:
        resp = await http.post(url, headers=headers, json=payload, timeout=TIMEOUT)
    except httpx.HTTPError as exc:
        raise LLMError(f"Couldn't reach {label}") from exc
    finally:
        if http is not HTTP:
            await http.aclose()
    if resp.status_code in (401, 403):
        raise LLMError(f"{who} rejected the API key")
    if resp.status_code == 404:
        raise LLMError(f"{who} doesn't have a model called {model} (or the URL is wrong)")
    if resp.status_code == 429:
        raise LLMError(f"{who} rate limit reached; try again shortly")
    if resp.status_code >= 400:
        raise LLMError(f"{who} error {resp.status_code}: {_error_text(resp)}")
    try:
        return resp.json()
    except ValueError as exc:
        raise LLMError(f"{who} returned something that isn't JSON") from exc


async def _openai(
    cfg: LLMConfig, base_url: str, system: str, prompt: str, *, official: bool
) -> LLMReply:
    label = "OpenAI" if official else "the model server"
    if official and not cfg.api_key:
        raise LLMError("Enter an OpenAI API key")
    headers = {"Authorization": f"Bearer {cfg.api_key}"} if cfg.api_key else {}
    payload: dict[str, Any] = {
        "model": cfg.model,
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": prompt}],
    }
    # OpenAI's current models take max_completion_tokens; compatible servers know max_tokens.
    payload["max_completion_tokens" if official else "max_tokens"] = MAX_TOKENS
    body = await _post(
        label, base_url.rstrip("/") + "/chat/completions", headers, payload, cfg.model
    )
    try:
        text = (body["choices"][0]["message"]["content"] or "").strip()
    except (KeyError, IndexError, TypeError) as exc:
        raise LLMError(f"{label[:1].upper() + label[1:]} returned an unexpected response") from exc
    if not text:
        raise LLMError("The model returned no text")
    usage = body.get("usage") or {}
    return LLMReply(text, usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0))


async def _gemini(cfg: LLMConfig, system: str, prompt: str) -> LLMReply:
    if not cfg.api_key:
        raise LLMError("Enter a Gemini API key")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{cfg.model}:generateContent"
    payload = {
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"maxOutputTokens": MAX_TOKENS},
    }
    body = await _post("Gemini", url, {"x-goog-api-key": cfg.api_key}, payload, cfg.model)
    try:
        parts = body["candidates"][0]["content"]["parts"]
        text = "".join(p.get("text", "") for p in parts).strip()
    except (KeyError, IndexError, TypeError) as exc:
        raise LLMError("Gemini returned no answer (it may have blocked the request)") from exc
    if not text:
        raise LLMError("The model returned no text")
    usage = body.get("usageMetadata") or {}
    return LLMReply(text, usage.get("promptTokenCount", 0), usage.get("candidatesTokenCount", 0))
