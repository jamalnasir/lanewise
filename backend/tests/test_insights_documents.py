"""Exceptions feed, analytics, and document uploads."""

import base64
from datetime import UTC, datetime, timedelta

from httpx import AsyncClient

from tests.conftest import shipment_payload
from tests.test_labels import buy, cheapest_test_quote

PDF = b"%PDF-1.4\n% test document\n"


async def test_exceptions_feed(client: AsyncClient, customer_id: str):
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    for st in ("assigned", "picked_up", "failed"):
        await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
    v = (
        await client.post(
            "/v1/vehicles",
            json={
                "code": "V-9",
                "next_service_on": (datetime.now(UTC) - timedelta(days=1)).date().isoformat(),
            },
        )
    ).json()
    out = (await client.get("/v1/exceptions")).json()
    kinds = {e["kind"]: e for e in out["items"]}
    assert kinds["failed_delivery"]["severity"] == "critical"
    assert kinds["failed_delivery"]["href"] == f"/shipments/{s['id']}"
    assert kinds["vehicle"]["ref"] == "V-9" and "overdue" in kinds["vehicle"]["title"]
    assert out["items"][0]["severity"] == "critical"  # most severe first
    assert out["counts"]["critical"] == 1
    only = (await client.get("/v1/exceptions", params={"severity": "high"})).json()
    assert all(e["severity"] == "high" for e in only["items"]) and v


async def test_analytics(client: AsyncClient, customer_id: str):
    start = datetime.now(UTC) - timedelta(days=2)
    body = shipment_payload(customer_id)
    body["pickup"]["window_start"] = start.isoformat()
    body["pickup"]["window_end"] = (start + timedelta(hours=1)).isoformat()
    body["delivery"]["window_start"] = (start + timedelta(hours=3)).isoformat()
    body["delivery"]["window_end"] = (start + timedelta(hours=5)).isoformat()
    s = (await client.post("/v1/shipments", json=body)).json()
    for st in ("assigned", "picked_up", "in_transit", "delivered"):
        await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
    a = (await client.get("/v1/analytics", params={"days": 7})).json()
    assert a["days"] == 7 and len(a["series"]) == 7
    # Delivery is dated by its window, which was two days ago.
    assert a["delivered"] == 1 and a["on_time_rate"] == 1.0
    assert a["by_customer"][0]["name"] == "Test Retail"
    assert a["lanes"][0]["lane"] == "Oakland → San Jose"


async def test_upload_list_download_verify(client: AsyncClient, customer_id: str):
    body = shipment_payload(customer_id, weight_lb=12, pallets=0)
    body["pickup"].update({"line1": "1450 Maritime St", "postal_code": "94607"})
    body["delivery"].update({"line1": "500 J St", "postal_code": "95814"})
    s = (await client.post("/v1/shipments", json=body)).json()
    resp = await client.post(
        "/v1/documents",
        json={
            "kind": "proof_of_delivery",
            "filename": "POD scan.pdf",
            "content_type": "application/pdf",
            "data_base64": base64.b64encode(PDF).decode(),
            "shipment_id": s["id"],
        },
    )
    assert resp.status_code == 201, resp.text
    doc = resp.json()
    assert doc["filename"] == "POD scan.pdf" and doc["shipment_number"] == s["number"]
    assert doc["status"] == "needs_review" and doc["uploaded_by"] == "Test Owner"

    file = await client.get(f"/v1/documents/{doc['id']}/file")
    assert file.content == PDF and file.headers["content-type"] == "application/pdf"
    assert (
        await client.patch(f"/v1/documents/{doc['id']}", json={"status": "verified"})
    ).status_code == 204

    # Bought labels show up as documents too.
    label = await buy(client, s["id"], await cheapest_test_quote(client, s["id"]))
    assert label.status_code == 200
    docs = (await client.get("/v1/documents", params={"shipment_id": s["id"]})).json()
    assert {d["source"] for d in docs["items"]} == {"upload", "label"}
    assert docs["needs_review"] == 0

    bad = await client.post(
        "/v1/documents",
        json={
            "kind": "other",
            "filename": "x.exe",
            "content_type": "application/x-msdownload",
            "data_base64": "AA==",
        },
    )
    assert bad.status_code == 400
