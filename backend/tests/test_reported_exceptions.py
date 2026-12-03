"""Logging an exception by hand, what it also does, and resolving it."""

import base64

from httpx import AsyncClient

from tests.conftest import shipment_payload

PNG = base64.b64encode(
    bytes.fromhex(
        "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
        "1f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082"
    )
).decode()


async def _active(client: AsyncClient, customer_id: str) -> dict:
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    for st in ("assigned", "picked_up", "in_transit"):
        await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
    return s


async def test_log_with_everything_then_resolve(client: AsyncClient, customer_id: str):
    await client.post(
        f"/v1/customers/{customer_id}/contacts",
        json={"name": "Ria Shah", "email": "ria@buyer.example", "is_primary": True},
    )
    s = await _active(client, customer_id)
    resp = await client.post(
        "/v1/exceptions/reported",
        json={
            "shipment_id": s["id"],
            "type": "temperature",
            "severity": "high",
            "description": "Reefer alarm at 41F near Vacaville",
            "add_to_timeline": True,
            "mark_at_risk": True,
            "draft_customer_update": True,
            "photos": [
                {"filename": "display.png", "content_type": "image/png", "data_base64": PNG}
            ],
        },
    )
    assert resp.status_code == 201, resp.text
    out = resp.json()
    assert out["shipment_number"] == s["number"] and out["status"] == "open"
    assert any("timeline" in d for d in out["done"])
    assert any("high risk" in d for d in out["done"])
    assert any("photo" in d for d in out["done"])
    assert out["suggestion_id"]

    shipment = (await client.get(f"/v1/shipments/{s['id']}")).json()
    assert shipment["risk_level"] == "high"
    assert any("Exception logged · Temperature" in e["description"] for e in shipment["events"])
    docs = (await client.get(f"/v1/documents?shipment_id={s['id']}")).json()["items"]
    assert [d["kind"] for d in docs] == ["photo"]
    sug = (await client.get("/v1/agents/suggestions", params={"agent": "customer"})).json()
    draft = next(x for x in sug["items"] if x["id"] == out["suggestion_id"])
    assert draft["action"]["to"] == "ria@buyer.example" and draft["status"] == "open"
    assert "Reefer alarm" in draft["body"]
    # An agent run doesn't expire the hand-made draft.
    await client.post("/v1/agents/run", params={"agent": "customer"})
    sug = (await client.get("/v1/agents/suggestions", params={"agent": "customer"})).json()
    assert any(x["id"] == out["suggestion_id"] and x["status"] == "open" for x in sug["items"])

    items = (await client.get("/v1/exceptions")).json()["items"]
    row = next(e for e in items if e["kind"] == "reported")
    assert row["severity"] == "high" and row["ref"] == s["number"]
    assert row["title"] == "Temperature · logged" and row["reported_id"] == out["id"]

    ok = await client.post(f"/v1/exceptions/reported/{out['id']}/resolve", json={})
    assert ok.status_code == 204, ok.text
    items = (await client.get("/v1/exceptions")).json()["items"]
    assert not any(e["kind"] == "reported" for e in items)
    again = await client.post(f"/v1/exceptions/reported/{out['id']}/resolve", json={})
    assert again.status_code == 400


async def test_log_minimal_and_bad_input(client: AsyncClient, customer_id: str):
    s = await _active(client, customer_id)
    resp = await client.post(
        "/v1/exceptions/reported",
        json={
            "shipment_id": s["id"],
            "type": "damage",
            "severity": "medium",
            "description": "Two cartons crushed",
            "add_to_timeline": False,
        },
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["done"] == [] and resp.json()["suggestion_id"] is None
    bad = await client.post(
        "/v1/exceptions/reported",
        json={
            "shipment_id": s["id"],
            "type": "damage",
            "severity": "medium",
            "description": "x",
        },
    )
    assert bad.status_code == 422
    pdf = await client.post(
        "/v1/exceptions/reported",
        json={
            "shipment_id": s["id"],
            "type": "damage",
            "severity": "low",
            "description": "Photo test",
            "photos": [
                {"filename": "a.pdf", "content_type": "application/pdf", "data_base64": PNG}
            ],
        },
    )
    assert pdf.status_code == 400
