"""Global search (command palette): groups, ranking, counts, hrefs, tenancy, roles."""

import base64

from httpx import AsyncClient

from tests.conftest import shipment_payload
from tests.test_auth import bearer, invite_and_accept
from tests.test_route_plans import create as create_plan


def _group(body: dict, kind: str) -> dict:
    return next(g for g in body["groups"] if g["kind"] == kind)


async def _customer(client: AsyncClient, name: str, **kw) -> dict:
    resp = await client.post("/v1/customers", json={"name": name} | kw)
    assert resp.status_code == 201, resp.text
    return resp.json()


async def test_search_every_group(client: AsyncClient):
    harbor = await _customer(
        client,
        "Harbor Goods",
        legal_name="Harbor Goods Holdings LLC",
        contacts=[{"name": "Laura Bennett", "email": "laura@harbor.example", "is_primary": True}],
    )
    ship = (await client.post("/v1/shipments", json=shipment_payload(harbor["id"]))).json()
    driver = (
        await client.post(
            "/v1/drivers",
            json={"name": "Ana Harbaugh", "phone": "(510) 555-0199", "skip_onboarding": True},
        )
    ).json()
    vehicle = (
        await client.post(
            "/v1/vehicles",
            json={"code": "V-301", "make": "Freightliner", "model": "Cascadia", "plate": "8HARB12"},
        )
    ).json()
    pdf = base64.b64encode(b"%PDF-1.4 test").decode()
    doc = await client.post(
        "/v1/documents",
        json={
            "kind": "driver_document",
            "filename": "harbaugh-medical-card.pdf",
            "content_type": "application/pdf",
            "data_base64": pdf,
            "driver_id": driver["id"],
        },
    )
    assert doc.status_code == 201, doc.text
    convo = await client.post(
        "/v1/inbox/conversations",
        json={
            "kind": "customer",
            "contact_id": harbor["contacts"][0]["id"],
            "subject": "Harbor dock hours",
            "body": "Hello",
        },
    )
    assert convo.status_code == 201, convo.text
    plan = await create_plan(client)

    body = (await client.get("/v1/search", params={"q": "harb"})).json()
    kinds = [g["kind"] for g in body["groups"]]
    # The shipment matches through its customer's name.
    # (the Harbor load has no driver, so it is also an exception)
    assert kinds == [
        "shipment",
        "customer",
        "driver",
        "vehicle",
        "exception",
        "document",
        "conversation",
    ]
    assert body["counts"]["route_plan"] == 0 and body["counts"]["customer"] == 1
    assert body["total"] == sum(g["count"] for g in body["groups"])

    c = _group(body, "customer")["items"][0]
    assert c["href"] == f"/customers/{harbor['id']}" and c["title"] == "Harbor Goods"
    assert c["subtitle"].startswith("Customer · 1 active shipment")
    d = _group(body, "driver")["items"][0]
    assert d["href"] == f"/drivers/{driver['id']}" and d["badge"] == "on_duty"
    v = _group(body, "vehicle")["items"][0]  # plate 8HARB12
    assert v["href"] == f"/vehicles/{vehicle['id']}" and v["badge"] == "in_service"
    doc_hit = _group(body, "document")["items"][0]
    assert doc_hit["href"] == f"/drivers/{driver['id']}" and doc_hit["badge"] == "needs_review"
    conv = _group(body, "conversation")["items"][0]
    assert conv["href"].startswith("/inbox?c=")

    # Shipments: by number, customer name, and city; lane and status come along.
    by_number = (await client.get("/v1/search", params={"q": ship["number"].lower()})).json()
    s = _group(by_number, "shipment")["items"][0]
    assert s["href"] == f"/shipments/{ship['id']}" and s["badge"] == "booked"
    assert s["title"] == f"{ship['number']} · Oakland to San Jose"
    assert "Harbor Goods" in s["subtitle"] and "window" in s["subtitle"]
    # Naming one shipment brings its customer along and offers a question for the analyst.
    related = _group(by_number, "customer")["items"]
    assert related[0]["title"] == "Harbor Goods" and related[0]["related"] is True
    assert by_number["ask_shipment_id"] == ship["id"]
    assert ship["number"] in by_number["ask"]
    by_city = (await client.get("/v1/search", params={"q": "san jose"})).json()
    assert _group(by_city, "shipment")["count"] == 1

    # Customers by contact name; vehicles by make and model; drivers by phone; plans by code.
    assert _group((await client.get("/v1/search?q=bennett")).json(), "customer")["count"] == 1
    assert _group((await client.get("/v1/search?q=freightliner cascadia")).json(), "vehicle")
    assert _group((await client.get("/v1/search?q=555-0199")).json(), "driver")
    plans = _group((await client.get("/v1/search?q=r-1001")).json(), "route_plan")
    assert plans["items"][0]["href"] == f"/routes?plan={plan['id']}"


async def test_ranking_limit_and_counts(client: AsyncClient):
    for name in ("Acme Northern", "Pacific Acme", "Acme", "Big Acme Co", "Acmeworks", "Zed Acme"):
        await _customer(client, name)
    body = (await client.get("/v1/search", params={"q": "ACME", "limit": 3})).json()
    group = _group(body, "customer")
    assert group["count"] == 6 and len(group["items"]) == 3
    # Exact, then prefixes (alphabetical), then word starts, then anything containing it.
    assert [i["title"] for i in group["items"]] == ["Acme", "Acme Northern", "Acmeworks"]
    tail = (await client.get("/v1/search", params={"q": "acme", "limit": 6})).json()
    titles = [i["title"] for i in _group(tail, "customer")["items"]]
    assert titles[3:] == ["Big Acme Co", "Pacific Acme", "Zed Acme"]


async def test_empty_wildcards_and_removed_records(client: AsyncClient):
    empty = (await client.get("/v1/search", params={"q": "   "})).json()
    assert empty == {
        "query": "",
        "total": 0,
        "counts": {
            "shipment": 0,
            "customer": 0,
            "driver": 0,
            "vehicle": 0,
            "route_plan": 0,
            "exception": 0,
            "document": 0,
            "conversation": 0,
        },
        "groups": [],
        "ask": None,
        "ask_shipment_id": None,
    }
    await _customer(client, "Plain Co")
    # LIKE wildcards are matched literally.
    assert (await client.get("/v1/search", params={"q": "%"})).json()["total"] == 0
    assert (await client.get("/v1/search", params={"q": "_"})).json()["total"] == 0

    d = (await client.post("/v1/drivers", json={"name": "Gone Driver"})).json()
    assert (await client.delete(f"/v1/drivers/{d['id']}")).status_code in (200, 204)
    assert (await client.get("/v1/search", params={"q": "gone"})).json()["total"] == 0


async def test_tenant_scoped_and_open_to_viewers(
    client: AsyncClient, other_client: AsyncClient, anon: AsyncClient
):
    await _customer(client, "Secret Freight")
    assert (await other_client.get("/v1/search", params={"q": "secret"})).json()["total"] == 0
    assert (await anon.get("/v1/search", params={"q": "secret"})).status_code == 401

    tokens = await invite_and_accept(client, anon, "viewer@example.com", "viewer")
    seen = await anon.get("/v1/search", params={"q": "secret"}, headers=bearer(tokens))
    assert seen.status_code == 200 and seen.json()["counts"]["customer"] == 1
