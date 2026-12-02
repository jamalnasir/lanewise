"""Exception rules decide which exceptions open and how severe they are."""

from httpx import AsyncClient

from app.modules.insights.rules import DEFAULT_RULES, Rule, Rules
from tests.test_route_exception_agents import _company, _failed_delivery


def test_threshold_rules_pick_the_most_specific_match():
    rules = Rules([Rule(t, n, s) for t, n, s in DEFAULT_RULES])
    assert rules.severity("late", 10) == "medium"
    assert rules.severity("late", 45) == "high"
    assert rules.severity("late", 0) is None
    assert rules.severity("unassigned", 3) == "medium"
    assert rules.severity("unassigned", 30) is None
    assert rules.severity("failed_delivery") == "critical"
    more = Rules([*[Rule(t, n, s) for t, n, s in DEFAULT_RULES], Rule("unassigned", 4, "high")])
    assert more.severity("unassigned", 3) == "high"
    assert more.severity("unassigned", 10) == "medium"
    off = Rules([Rule("late", 30, "high", enabled=False)])
    assert off.severity("late", 45) is None


async def _rules_body(client: AsyncClient) -> list[dict]:
    data = (await client.get("/v1/exception-rules")).json()
    return [
        {k: r[k] for k in ("trigger", "threshold", "severity", "enabled")} for r in data["rules"]
    ]


async def test_defaults_then_saved_rules_change_the_exceptions_list(client: AsyncClient):
    await _company(client)
    s = await _failed_delivery(client)
    data = (await client.get("/v1/exception-rules")).json()
    assert data["saved"] is False
    assert len(data["rules"]) == len(DEFAULT_RULES)
    failed = next(r for r in data["rules"] if r["trigger"] == "failed_delivery")
    assert failed["agent"] == "exception" and failed["mode"] == "approve_first"
    assert failed["mode_label"] == "Ask first" and failed["when"] == "A delivery fails"
    flag = next(r for r in data["rules"] if r["trigger"] == "store_sync")
    assert flag["agent"] == "" and flag["mode_label"] == "Flag only"

    items = (await client.get("/v1/exceptions")).json()["items"]
    assert any(e["id"] == f"failed:{s['id']}" and e["severity"] == "critical" for e in items)

    # Failed deliveries as high, then switched off: the exception follows the rules.
    body = await _rules_body(client)
    for r in body:
        if r["trigger"] == "failed_delivery":
            r["severity"] = "high"
    saved = await client.put("/v1/exception-rules", json={"rules": body})
    assert saved.status_code == 200, saved.text
    assert saved.json()["saved"] is True
    items = (await client.get("/v1/exceptions")).json()["items"]
    assert any(e["id"] == f"failed:{s['id']}" and e["severity"] == "high" for e in items)

    for r in body:
        if r["trigger"] == "failed_delivery":
            r["enabled"] = False
    assert (await client.put("/v1/exception-rules", json={"rules": body})).status_code == 200
    items = (await client.get("/v1/exceptions")).json()["items"]
    assert not any(e["id"] == f"failed:{s['id']}" for e in items)
    # Missing nothing (it is only off), so it isn't suggested back.
    data = (await client.get("/v1/exception-rules")).json()
    assert not any(x["trigger"] == "failed_delivery" for x in data["suggested"])


async def test_bad_rules_are_refused(client: AsyncClient):
    bad = {"trigger": "late", "threshold": None, "severity": "high"}
    assert (await client.put("/v1/exception-rules", json={"rules": [bad]})).status_code == 422
    unknown = {"trigger": "weather", "severity": "high"}
    assert (await client.put("/v1/exception-rules", json={"rules": [unknown]})).status_code == 422
    twice = [{"trigger": "late", "threshold": 30, "severity": "high"}] * 2
    assert (await client.put("/v1/exception-rules", json={"rules": twice})).status_code == 400
    assert (await client.put("/v1/exception-rules", json={"rules": []})).status_code == 400


async def test_removed_built_in_rule_is_suggested_back(client: AsyncClient):
    body = [r for r in await _rules_body(client) if r["trigger"] != "return_requested"]
    assert (await client.put("/v1/exception-rules", json={"rules": body})).status_code == 200
    data = (await client.get("/v1/exception-rules")).json()
    sug = next(x for x in data["suggested"] if x["trigger"] == "return_requested")
    assert sug["severity"] == "low" and sug["when"] == "A buyer asks for a return"
