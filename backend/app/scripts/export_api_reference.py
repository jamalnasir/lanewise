"""Write the data for the public API reference (web /developers/reference):

    python -m app.scripts.export_api_reference [../web/src/lib/api-reference.json]

Built from the running app's routes, so it lists exactly the endpoints an API key can call,
and whether each needs a read or a read-and-write key (from the endpoint's role check).
Endpoints only people can use (sign-in, team, billing, API keys themselves) are left out.
"""

import json
import sys
from pathlib import Path
from typing import Any

from fastapi.routing import APIRoute

from app.core.tenancy import get_tenant
from app.entrypoints.api import create_app
from app.modules.identity.models import Role
from app.modules.iot.api import _device_session

# Areas that are about people and the workspace, not shipping data.
SKIP_TAGS = {
    "auth",
    "organization",
    "api keys",
    "audit",
    "billing",
    "notifications",
    "dev",
    "ops",
    "feedback",
    "webhooks",  # managed in Settings; documented as a guide instead
}
READ, WRITE = str(Role.VIEWER), str(Role.OPERATIONS_MANAGER)
# Pydantic names clashing models "app__modules__shipments__schemas__StopIn": shown as
# "StopIn", or "shipments.StopIn" when two modules both have one.
DISPLAY: dict[str, str] = {}


def _display_names(names: list[str]) -> dict[str, str]:
    short = [n.rsplit("__", 1)[-1] for n in names]
    out = {}
    for n, sh in zip(names, short, strict=True):
        if "__" in n and short.count(sh) > 1:
            out[n] = f"{n.split('__')[2]}.{sh}"
        else:
            out[n] = sh
    return out


def _routes(routes) -> list:
    """Every API route, including those of included routers (FastAPI 0.16x keeps included
    routers as wrappers whose effective_route_contexts() carry the full path and dependencies)."""
    out = []
    for r in routes:
        if isinstance(r, APIRoute):
            out.append(r)
        elif hasattr(r, "effective_route_contexts"):
            out += [c for c in r.effective_route_contexts() if hasattr(c, "dependant")]
    return out


def _calls(dependant) -> list:
    out = []
    for d in dependant.dependencies:
        out.append(d.call)
        out += _calls(d)
    return out


def _roles(call) -> frozenset[str] | None:
    """The `allowed` set of a require_role() check, if `call` is one."""
    for cell in getattr(call, "__closure__", None) or ():
        value = cell.cell_contents
        if isinstance(value, frozenset) and value and all(isinstance(v, str) for v in value):
            return value
    return None


def key_access(route) -> str | None:
    """'read', 'write', 'device' (a sensor's own key) or None (no API key can call it)."""
    calls = _calls(route.dependant)
    if any(c is _device_session for c in calls):
        return "device"
    if not any(c is get_tenant for c in calls) and not any(_roles(c) for c in calls):
        return None  # public, or not tied to a company
    allowed: frozenset[str] | None = None
    for c in calls:
        r = _roles(c)
        if r is not None:
            allowed = r if allowed is None else allowed & r
    if allowed is None or READ in allowed:
        return "read"  # any key, including read-only ones
    if WRITE in allowed:
        return "write"
    return None


def _ref_name(schema: dict) -> str | None:
    ref = schema.get("$ref") or next(
        (s.get("$ref") for s in schema.get("anyOf", []) + schema.get("allOf", []) if "$ref" in s),
        None,
    )
    if ref:
        name = ref.rsplit("/", 1)[-1]
        return DISPLAY.get(name, name)
    if schema.get("type") == "array" and isinstance(schema.get("items"), dict):
        inner = _ref_name(schema["items"])
        return f"{inner}[]" if inner else None
    return None


def _type(schema: dict) -> str:
    if name := _ref_name(schema):
        return name
    if "anyOf" in schema:
        parts = [_type(s) for s in schema["anyOf"] if s.get("type") != "null"]
        nullable = any(s.get("type") == "null" for s in schema["anyOf"])
        return " | ".join(parts) + (" | null" if nullable else "")
    if "enum" in schema:
        return " | ".join(json.dumps(v) for v in schema["enum"])
    if "const" in schema:
        return json.dumps(schema["const"])
    t = schema.get("type", "any")
    if t == "array":
        return f"{_type(schema.get('items', {}))}[]"
    fmt = schema.get("format")
    return f"{t} ({fmt})" if fmt in {"uuid", "date-time", "date", "decimal", "email"} else t


def _fields(schema: dict) -> list[dict]:
    required = set(schema.get("required", []))
    return [
        {
            "name": name,
            "type": _type(prop),
            "required": name in required,
            "description": prop.get("description", ""),
        }
        for name, prop in schema.get("properties", {}).items()
    ]


def _deprecation(endpoint: str) -> dict[str, str | None] | None:
    from app.core import versioning

    d = versioning.DEPRECATIONS.get(endpoint)
    if d is None:
        return None
    return {"since": d.since, "sunset": d.sunset, "replacement": d.replacement, "note": d.note}


def build() -> dict[str, Any]:
    app = create_app()
    spec = app.openapi()
    raw = spec.get("components", {}).get("schemas", {})
    DISPLAY.clear()
    DISPLAY.update(_display_names(list(raw)))
    schemas = {DISPLAY[k]: v for k, v in raw.items()}
    endpoints = []
    used: set[str] = set()
    for route in _routes(app.routes):
        if not route.include_in_schema:
            continue
        tag = (route.tags or ["other"])[0]
        if tag in SKIP_TAGS or not route.path.startswith("/v1/"):
            continue
        access = key_access(route)
        if access is None:
            continue
        for method in sorted(route.methods - {"HEAD"}):
            op = spec["paths"][route.path][method.lower()]
            params = [
                {
                    "name": p["name"],
                    "in": p["in"],
                    "type": _type(p.get("schema", {})),
                    "required": p.get("required", False),
                    "description": p.get("description", ""),
                }
                for p in op.get("parameters", [])
                if p["in"] in {"path", "query", "header"}
            ]
            body = op.get("requestBody", {}).get("content", {})
            body_schema = next(iter(body.values()), {}).get("schema", {}) if body else {}
            ok = next((c for c in op.get("responses", {}) if c.startswith("2")), "200")
            resp = op.get("responses", {}).get(ok, {}).get("content", {})
            resp_schema = resp.get("application/json", {}).get("schema", {})
            for name in (_ref_name(body_schema), _ref_name(resp_schema)):
                if name:
                    used.add(name.removesuffix("[]"))
            endpoints.append(
                {
                    "id": op.get("operationId", ""),
                    "method": method,
                    "path": route.path,
                    "tag": tag,
                    "summary": op.get("summary", ""),
                    "description": (op.get("description") or "").strip(),
                    "access": access,
                    "params": params,
                    "body": _ref_name(body_schema) or (_type(body_schema) if body else None),
                    "body_type": next(iter(body), None),
                    "status": int(ok) if ok.isdigit() else 200,
                    "response": _ref_name(resp_schema)
                    or (_type(resp_schema) if resp_schema else None),
                    # FastAPI labels file downloads JSON with an empty schema: say nothing.
                    "deprecated": _deprecation(f"{method} {route.path}"),
                    "response_type": next(iter(resp), None) if resp_schema else None,
                }
            )
    # Schemas used directly, plus the ones they point to (one level is enough for a reference).
    for name in list(used):
        for prop in schemas.get(name, {}).get("properties", {}).values():
            if (ref := _ref_name(prop)) and ref.removesuffix("[]") in schemas:
                used.add(ref.removesuffix("[]"))
    models = {
        name: {
            "description": schemas[name].get("description", ""),
            "fields": _fields(schemas[name]),
        }
        for name in sorted(used)
        if name in schemas and schemas[name].get("type") == "object"
    }
    from app.core import versioning
    from app.modules.webhooks.service import TOPICS

    return {
        "version": spec["info"]["version"],
        "endpoints": endpoints,
        "models": models,
        "webhook_topics": [{"type": k, "description": v} for k, v in TOPICS.items()],
        "versions": [
            {
                "date": v.date,
                "summary": v.summary,
                "changes": [
                    {"description": c.description, "endpoints": list(c.endpoints)}
                    for c in v.changes
                ],
            }
            for v in reversed(versioning.VERSIONS)  # newest first
        ],
        "latest_version": versioning.latest(),
    }


def main() -> None:
    target = Path(sys.argv[1] if len(sys.argv) > 1 else "../web/src/lib/api-reference.json")
    data = build()
    target.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {target}: {len(data['endpoints'])} endpoints, {len(data['models'])} models")


if __name__ == "__main__":
    main()
