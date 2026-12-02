"""Shipping rules: building them, the first match deciding the recommended quote, and previews."""

from decimal import Decimal
from types import SimpleNamespace

from httpx import AsyncClient

from app.modules.shipping_rules import engine
from tests.test_labels import addressed_shipment


def _q(carrier: str, code: str, amount: str, days: int | None):
    return SimpleNamespace(
        carrier=carrier, service_code=code, amount=Decimal(amount), transit_days=days
    )


def test_choose_cheapest_fastest_and_service():
    quotes = [
        _q("ups", "03", "40.00", 4),
        _q("fedex", "PRIORITY_OVERNIGHT", "90.00", 1),
        _q("ups", "02", "60.00", 2),
    ]
    assert engine.choose({"select": "cheapest"}, quotes).recommended == 0
    assert engine.choose({"select": "fastest"}, quotes).recommended == 1
    only_ups = engine.choose({"select": "fastest", "carriers": ["ups"]}, quotes)
    assert only_ups.recommended == 2 and only_ups.excluded == {1: "Carrier not allowed by the rule"}
    quick = engine.choose({"select": "cheapest", "max_transit_days": 2}, quotes)
    assert quick.recommended == 2 and 0 in quick.excluded
    svc = engine.choose(
        {"select": "service", "carrier": "fedex", "service_code": "PRIORITY_OVERNIGHT"}, quotes
    )
    assert svc.recommended == 1 and not svc.note
    missing = engine.choose({"select": "service", "carrier": "dhl", "service_code": "N"}, quotes)
    assert missing.recommended == 0 and "didn't quote" in missing.note
    none = engine.choose({"select": "cheapest", "carriers": ["usps"]}, quotes)
    assert none.recommended is None and "No quote" in none.note


def test_conditions():
    s = SimpleNamespace(
        weight_lb=7400,
        pallets=12,
        destination_country="CA",
        destination_region="on",
        destination_postal_code="M5V 2T6",
        origin_country="US",
        origin_region="CA",
        customer_id="c-1",
        equipment="Reefer 53'",
    )
    f = engine.facts(s)
    ok = engine.condition_matches
    assert ok({"field": "weight_lb", "op": "gte", "value": 150}, f)
    assert not ok({"field": "pallets", "op": "lt", "value": 10}, f)
    assert ok({"field": "international", "op": "is", "value": True}, f)
    assert ok({"field": "destination_region", "op": "in", "value": ["ON", "QC"]}, f)
    assert ok({"field": "destination_postal_code", "op": "starts_with", "value": "m5v"}, f)
    assert ok({"field": "equipment", "op": "contains", "value": "reefer"}, f)
    assert ok({"field": "customer_id", "op": "in", "value": ["c-1", "c-2"]}, f)
    assert not ok({"field": "customer_id", "op": "not_in", "value": ["c-1"]}, f)
    assert not ok({"field": "nope", "op": "is", "value": "x"}, f)


async def test_first_matching_rule_marks_the_recommended_quote(
    client: AsyncClient, customer_id: str
):
    catalog = (await client.get("/v1/shipping-rules/catalog")).json()
    tests = [c for c in catalog["carriers"] if c["test"]]
    assert tests and {c["code"] for c in catalog["carriers"]} >= {"ups", "fedex", "usps", "dhl"}

    # A rule that doesn't match (weight under 100 lb), then one that does.
    light = await client.post(
        "/v1/shipping-rules",
        json={
            "name": "Light parcels",
            "conditions": [{"field": "weight_lb", "op": "lt", "value": 100}],
            "action": {"select": "cheapest"},
        },
    )
    assert light.status_code == 201, light.text
    heavy = await client.post(
        "/v1/shipping-rules",
        json={
            "name": "Heavy in California",
            "conditions": [
                {"field": "weight_lb", "op": "gte", "value": 1000},
                {"field": "destination_region", "op": "is", "value": "ca"},
                {"field": "customer_id", "op": "in", "value": [customer_id]},
            ],
            "action": {"select": "fastest", "carriers": ["baylink", "swiftline"]},
        },
    )
    assert heavy.status_code == 201, heavy.text
    h = heavy.json()
    assert h["position"] == 2
    assert h["summary"].startswith("When Weight at least 1,000 lb and Destination state is ca")
    assert "pick the fastest quote from BayLink Express, Swiftline Freight" in h["summary"]

    s = await addressed_shipment(client, customer_id)
    rates = (await client.post(f"/v1/shipments/{s['id']}/rates")).json()
    assert rates["rule"]["name"] == "Heavy in California" and rates["rule"]["note"] == ""
    [rec] = [q for q in rates["quotes"] if q["recommended"]]
    allowed = [q for q in rates["quotes"] if not q["excluded_reason"]]
    assert rec["carrier"] in {"baylink", "swiftline"}
    assert rec["transit_days"] == min(q["transit_days"] for q in allowed)
    pacific = [q for q in rates["quotes"] if q["carrier"] == "pacific"]
    assert pacific and all(q["excluded_reason"] for q in pacific)

    preview = (
        await client.post("/v1/shipping-rules/preview", json={"shipment_id": s["id"]})
    ).json()
    assert preview["matched"]["name"] == "Heavy in California"
    first = preview["rules"][0]
    assert first["matched"] is False and first["checks"] == [
        {"text": "Weight under 100 lb", "ok": False}
    ]

    # Reorder, switch off, and the other rule (or none) applies.
    order = [h["id"], light.json()["id"]]
    listed = (await client.post("/v1/shipping-rules/reorder", json={"ids": order})).json()
    assert [r["id"] for r in listed] == order
    await client.patch(f"/v1/shipping-rules/{h['id']}", json={"enabled": False})
    again = (await client.post(f"/v1/shipments/{s['id']}/rates")).json()
    assert again["rule"] is None and not any(q["recommended"] for q in again["quotes"])

    assert (await client.delete(f"/v1/shipping-rules/{h['id']}")).status_code == 204
    assert len((await client.get("/v1/shipping-rules")).json()) == 1


async def test_a_specific_service_and_validation(client: AsyncClient, customer_id: str):
    bad_field = await client.post(
        "/v1/shipping-rules",
        json={
            "name": "x",
            "conditions": [{"field": "colour", "op": "is", "value": "red"}],
            "action": {},
        },
    )
    assert bad_field.status_code == 422
    bad_op = await client.post(
        "/v1/shipping-rules",
        json={
            "name": "x",
            "conditions": [{"field": "weight_lb", "op": "starts_with", "value": 3}],
            "action": {},
        },
    )
    assert bad_op.status_code == 422
    no_service = await client.post(
        "/v1/shipping-rules", json={"name": "x", "action": {"select": "service", "carrier": "ups"}}
    )
    assert no_service.status_code == 422

    made = await client.post(
        "/v1/shipping-rules",
        json={
            "name": "Everything by Pacific",
            "action": {
                "select": "service",
                "carrier": "pacific",
                "service_code": "Dedicated Truck",
            },
        },
    )
    assert made.status_code == 201, made.text
    assert made.json()["summary"] == "Every shipment → use Dedicated Truck (Pacific Dedicated)"
    s = await addressed_shipment(client, customer_id)
    rates = (await client.post(f"/v1/shipments/{s['id']}/rates")).json()
    [rec] = [q for q in rates["quotes"] if q["recommended"]]
    assert (rec["carrier"], rec["service_code"]) == ("pacific", "Dedicated Truck")
