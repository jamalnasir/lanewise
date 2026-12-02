"""Evaluating shipping rules: does a rule match a shipment, and which quote it recommends.

Pure functions over plain values, so the API, the rates endpoint and tests share them.
"""

from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Literal, Protocol

Kind = Literal["number", "text", "bool", "customer"]

# What a condition can look at, and how people read it.
FIELDS: dict[str, dict[str, Any]] = {
    "weight_lb": {"label": "Weight", "kind": "number", "unit": "lb"},
    "pallets": {"label": "Pallets", "kind": "number", "unit": ""},
    "destination_country": {"label": "Destination country", "kind": "text"},
    "destination_region": {"label": "Destination state", "kind": "text"},
    "destination_postal_code": {"label": "Destination postal code", "kind": "text"},
    "origin_region": {"label": "Pickup state", "kind": "text"},
    "international": {"label": "International", "kind": "bool"},
    "customer_id": {"label": "Customer", "kind": "customer"},
    "equipment": {"label": "Equipment", "kind": "text"},
}

OPS: dict[Kind, dict[str, str]] = {
    "number": {"lt": "under", "lte": "at most", "gt": "over", "gte": "at least", "eq": "exactly"},
    "text": {
        "is": "is",
        "is_not": "is not",
        "in": "is one of",
        "not_in": "is not one of",
        "starts_with": "starts with",
        "contains": "contains",
    },
    "bool": {"is": "is"},
    "customer": {"in": "is one of", "not_in": "is not one of"},
}

SELECT = {
    "cheapest": "the cheapest",
    "fastest": "the fastest",
    "service": "a specific service",
}


class ShipmentLike(Protocol):
    weight_lb: Any
    pallets: int
    destination_country: str
    destination_region: str
    destination_postal_code: str
    origin_country: str
    origin_region: str
    customer_id: Any
    equipment: str


def facts(s: ShipmentLike) -> dict[str, Any]:
    return {
        "weight_lb": float(s.weight_lb or 0),
        "pallets": int(s.pallets or 0),
        "destination_country": (s.destination_country or "").upper(),
        "destination_region": (s.destination_region or "").upper(),
        "destination_postal_code": (s.destination_postal_code or "").upper().replace(" ", ""),
        "origin_region": (s.origin_region or "").upper(),
        "international": (s.origin_country or "US").upper()
        != (s.destination_country or "US").upper(),
        "customer_id": str(s.customer_id),
        "equipment": (s.equipment or "").lower(),
    }


def _norm_text(field_name: str, v: Any) -> str:
    t = str(v).strip()
    if field_name == "equipment":
        return t.lower()
    return t.upper().replace(" ", "") if field_name.endswith("postal_code") else t.upper()


def condition_matches(c: dict[str, Any], f: dict[str, Any]) -> bool:
    name, op, value = c.get("field"), c.get("op"), c.get("value")
    if name not in FIELDS:
        return False
    kind: Kind = FIELDS[name]["kind"]
    have = f[name]
    if kind == "number":
        try:
            want = float(value)
        except (TypeError, ValueError):
            return False
        return {
            "lt": have < want,
            "lte": have <= want,
            "gt": have > want,
            "gte": have >= want,
            "eq": have == want,
        }.get(op, False)
    if kind == "bool":
        return have is bool(value)
    if kind == "customer":
        ids = {str(v) for v in (value if isinstance(value, list) else [value])}
        return (have in ids) if op == "in" else (have not in ids) if op == "not_in" else False
    values = value if isinstance(value, list) else [value]
    want = [_norm_text(name, v) for v in values if str(v).strip()]
    if not want:
        return False
    if op == "is":
        return have == want[0]
    if op == "is_not":
        return have != want[0]
    if op == "in":
        return have in want
    if op == "not_in":
        return have not in want
    if op == "starts_with":
        return any(have.startswith(w) for w in want)
    if op == "contains":
        return any(w in have for w in want)
    return False


class RuleLike(Protocol):
    id: Any
    name: str
    enabled: bool
    conditions: list[dict[str, Any]]
    action: dict[str, Any]


def first_match(rules: list[RuleLike], s: ShipmentLike) -> RuleLike | None:
    f = facts(s)
    for r in rules:
        if r.enabled and all(condition_matches(c, f) for c in r.conditions or []):
            return r
    return None


def describe_condition(c: dict[str, Any], customers: dict[str, str] | None = None) -> str:
    meta = FIELDS.get(c.get("field", ""), {"label": c.get("field"), "kind": "text"})
    op = OPS.get(meta["kind"], {}).get(c.get("op", ""), c.get("op", ""))
    v = c.get("value")
    if meta["kind"] == "bool":
        return f"{meta['label']}: {'yes' if v else 'no'}"
    if meta["kind"] == "customer":
        ids = v if isinstance(v, list) else [v]
        v = ", ".join((customers or {}).get(str(i), "a removed customer") for i in ids)
    elif isinstance(v, list):
        v = ", ".join(str(x) for x in v)
    elif isinstance(v, float) and v.is_integer():
        v = f"{int(v):,}"
    unit = f" {meta.get('unit')}" if meta.get("unit") else ""
    return f"{meta['label']} {op} {v}{unit}"


def describe_action(a: dict[str, Any], carrier_names: dict[str, str] | None = None) -> str:
    def name(code: str) -> str:
        return (carrier_names or {}).get(code, code.upper())

    sel = a.get("select", "cheapest")
    if sel == "service":
        carrier = name(a.get("carrier", ""))
        service = str(a.get("service_name") or a.get("service_code"))
        # "use UPS Ground" when the service names its carrier, else "use Dedicated Truck (Pacific)".
        text = f"use {service}" if service.startswith(carrier) else f"use {service} ({carrier})"
    else:
        text = f"pick {SELECT.get(sel, sel)} quote"
    if a.get("carriers"):
        text += f" from {', '.join(name(c) for c in a['carriers'])}"
    if a.get("max_transit_days"):
        text += f" arriving within {a['max_transit_days']} day(s)"
    return text


# ---------------------------------------------------------------- choosing among quotes


class QuoteLike(Protocol):
    carrier: str
    service_code: str
    amount: Decimal
    transit_days: int | None


@dataclass
class Choice:
    recommended: int | None  # index into the quotes
    excluded: dict[int, str] = field(default_factory=dict)  # index -> why it's set aside
    note: str = ""


def choose(action: dict[str, Any], quotes: list[QuoteLike]) -> Choice:
    carriers = {c.lower() for c in action.get("carriers") or []}
    max_days = action.get("max_transit_days")
    excluded: dict[int, str] = {}
    for i, q in enumerate(quotes):
        if carriers and q.carrier.lower() not in carriers:
            excluded[i] = "Carrier not allowed by the rule"
        elif max_days and (q.transit_days is None or q.transit_days > max_days):
            excluded[i] = f"Takes longer than {max_days} day(s)"
    ok = [i for i in range(len(quotes)) if i not in excluded]
    if not ok:
        return Choice(None, excluded, "No quote meets this rule; pick one yourself")

    def cheapest(i: int):
        q = quotes[i]
        return (q.amount, q.transit_days if q.transit_days is not None else 999)

    def fastest(i: int):
        q = quotes[i]
        return (q.transit_days if q.transit_days is not None else 999, q.amount)

    sel = action.get("select", "cheapest")
    if sel == "service":
        want_c = str(action.get("carrier", "")).lower()
        want_s = str(action.get("service_code", ""))
        for i in ok:
            if quotes[i].carrier.lower() == want_c and quotes[i].service_code == want_s:
                return Choice(i, excluded)
        return Choice(
            min(ok, key=cheapest),
            excluded,
            "The rule's service didn't quote; the cheapest allowed quote is suggested",
        )
    return Choice(min(ok, key=fastest if sel == "fastest" else cheapest), excluded)
