"""Asking a driver for a document, and the upload that completes the request."""

import base64

from httpx import AsyncClient

from app.core.email import get_dev_mailbox
from tests.conftest import shipment_payload


async def _driver(client: AsyncClient, email: str = "") -> dict:
    body = {"name": "Ana Local", "skip_onboarding": True, "home_base": "Oakland", "email": email}
    resp = await client.post("/v1/drivers", json=body)
    assert resp.status_code == 201, resp.text
    return resp.json()


async def test_request_emails_the_driver_and_the_upload_completes_it(
    client: AsyncClient, customer_id: str
):
    driver = await _driver(client, "ana@drivers.example")
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    mailbox = get_dev_mailbox().messages
    mailbox.clear()
    resp = await client.post(
        "/v1/documents/request",
        json={"kind": "proof_of_delivery", "driver_id": driver["id"], "shipment_id": s["id"]},
    )
    assert resp.status_code == 201, resp.text
    out = resp.json()
    assert out["emailed"] is True and out["note"] == ""
    doc = out["document"]
    assert doc["status"] == "requested" and doc["filename"] == f"POD_{s['number']}"
    assert doc["shipment_number"] == s["number"] and doc["driver_name"] == "Ana Local"
    assert len(mailbox) == 1 and mailbox[0].to == "ana@drivers.example"
    assert s["number"] in mailbox[0].subject

    listed = (await client.get("/v1/documents")).json()
    assert listed["requested"] == 1
    # Nothing to download yet.
    assert (await client.get(f"/v1/documents/{doc['id']}/file")).status_code == 404

    pdf = base64.b64encode(b"%PDF-1.4 pod").decode()
    up = await client.post(
        "/v1/documents",
        json={
            "kind": "proof_of_delivery",
            "filename": "pod.pdf",
            "content_type": "application/pdf",
            "data_base64": pdf,
            "fulfils_id": doc["id"],
        },
    )
    assert up.status_code == 201, up.text
    done = up.json()
    assert done["id"] == doc["id"] and done["status"] == "needs_review"
    assert done["shipment_id"] == s["id"] and done["driver_id"] == driver["id"]
    assert (await client.get(f"/v1/documents/{doc['id']}/file")).status_code == 200
    again = await client.post(
        "/v1/documents",
        json={
            "kind": "proof_of_delivery",
            "filename": "pod.pdf",
            "content_type": "application/pdf",
            "data_base64": pdf,
            "fulfils_id": doc["id"],
        },
    )
    assert again.status_code == 400


async def test_request_without_an_email_is_only_recorded(client: AsyncClient):
    driver = await _driver(client)
    resp = await client.post(
        "/v1/documents/request", json={"kind": "driver_document", "driver_id": driver["id"]}
    )
    assert resp.status_code == 201, resp.text
    out = resp.json()
    assert out["emailed"] is False and "no email address" in out["note"]
    assert out["document"]["filename"] == "Driver_doc_Ana_Local"


async def test_coverage_counts_bols_on_active_loads(client: AsyncClient, customer_id: str):
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    for st in ("assigned", "picked_up"):
        await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
    cov = (await client.get("/v1/documents")).json()["coverage"]
    assert cov["active_loads"] == 1 and cov["active_with_bol"] == 0
    pdf = base64.b64encode(b"%PDF-1.4 bol").decode()
    await client.post(
        "/v1/documents",
        json={
            "kind": "bill_of_lading",
            "filename": "bol.pdf",
            "content_type": "application/pdf",
            "data_base64": pdf,
            "shipment_id": s["id"],
        },
    )
    cov = (await client.get("/v1/documents")).json()["coverage"]
    assert cov["active_with_bol"] == 1
