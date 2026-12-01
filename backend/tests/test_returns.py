"""Returns: the team's flow (approve, label, email, receive) and the buyer's public page."""

from httpx import AsyncClient

from app.core.email import get_dev_mailbox
from tests.conftest import shipment_payload
from tests.test_customs import DECLARATION, TORONTO
from tests.test_labels import buy, cheapest_test_quote


async def delivered_shipment(client: AsyncClient, customer_id: str, delivery: dict | None = None):
    body = shipment_payload(customer_id, weight_lb=12, pallets=0)
    body["pickup"].update({"line1": "1450 Maritime St", "postal_code": "94607"})
    body["delivery"].update(
        delivery or {"line1": "500 J St", "postal_code": "95814", "contact": "Maya Chen"}
    )
    s = (await client.post("/v1/shipments", json=body)).json()
    if delivery and delivery.get("country", "US") != "US":
        assert (
            await client.put(f"/v1/shipments/{s['id']}/customs", json=DECLARATION)
        ).status_code == 200
    label = await buy(client, s["id"], await cheapest_test_quote(client, s["id"]))
    assert label.status_code == 200, label.text
    for status in ("assigned", "picked_up", "in_transit", "delivered"):
        resp = await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": status})
        assert resp.status_code == 200, resp.text
    return label.json()


def last_email(to: str):
    return next(m for m in get_dev_mailbox().messages if m.to == to)


async def test_team_return_creates_reversed_shipment_and_emails_label(
    client: AsyncClient, customer_id: str
):
    s = await delivered_shipment(client, customer_id)
    info = (await client.get(f"/v1/shipments/{s['id']}/returns")).json()
    assert info["can_return"] is True and info["return_of"] is None

    resp = await client.post(
        f"/v1/shipments/{s['id']}/returns",
        json={"reason": "damaged", "notes": "Box crushed", "contact_email": "maya@example.com"},
    )
    assert resp.status_code == 201, resp.text
    rr = resp.json()
    assert rr["number"] == "RMA-1001" and rr["status"] == "approved"
    assert rr["reason_label"] == "Arrived damaged"

    ret = (await client.get(f"/v1/shipments/{rr['return_shipment_id']}")).json()
    assert ret["status"] == "draft"
    assert ret["origin_line1"] == "500 J St" and ret["origin_postal_code"] == "95814"
    assert (
        ret["destination_line1"] == "1450 Maritime St" and ret["destination_contact"] == "Returns"
    )
    assert ret["customer_reference"].startswith("Return RMA-1001")

    # One open return per shipment; a return shipment can't itself be returned.
    again = await client.post(f"/v1/shipments/{s['id']}/returns", json={"reason": "other"})
    assert again.status_code == 409
    info = (await client.get(f"/v1/shipments/{ret['id']}/returns")).json()
    assert info["return_of"]["number"] == "RMA-1001" and info["can_return"] is False

    label = await buy(client, ret["id"], await cheapest_test_quote(client, ret["id"]))
    assert label.status_code == 200
    page = (await client.get("/v1/returns")).json()
    item = page["items"][0]
    assert item["status"] == "label_created" and item["label_emailed_at"]
    assert item["return_tracking_number"] == label.json()["tracking_number"]
    mail = last_email("maya@example.com")
    assert mail.subject == "Your return label for RMA-1001"
    assert mail.attachments[0][0] == "RMA-1001-label.pdf"
    assert mail.attachments[0][1].startswith(b"%PDF")

    # Voiding the return label puts it back to approved.
    assert (await client.post(f"/v1/shipments/{ret['id']}/label/void")).status_code == 200
    assert (await client.get("/v1/returns")).json()["items"][0]["status"] == "approved"
    done = await client.post(f"/v1/returns/{rr['id']}/received")
    assert done.json()["status"] == "received" and done.json()["received_at"]
    assert (await client.get("/v1/returns")).json()["counts"]["received"] == 1


async def test_only_finished_shipments_can_be_returned(client: AsyncClient, customer_id: str):
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    resp = await client.post(f"/v1/shipments/{s['id']}/returns", json={"reason": "other"})
    assert resp.status_code == 400


async def test_buyer_requests_return_on_public_page(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    s = await delivered_shipment(client, customer_id)
    tracking = s["tracking_number"]

    wrong = await anon.post(
        "/v1/public/returns/lookup", json={"tracking_number": tracking, "postal_code": "10001"}
    )
    unknown = await anon.post(
        "/v1/public/returns/lookup", json={"tracking_number": "NOPE12345", "postal_code": "95814"}
    )
    assert wrong.status_code == unknown.status_code == 404
    assert wrong.json() == unknown.json()  # no hint which part was wrong

    found = await anon.post(
        "/v1/public/returns/lookup",
        json={"tracking_number": tracking.lower(), "postal_code": " 95814 "},
    )
    assert found.status_code == 200, found.text
    info = found.json()
    assert info["company"] == "Company A" and info["returnable"] is True
    assert info["city"] == "San Jose" and len(info["reasons"]) == 6
    assert "shipment_id" not in info and "number" not in info

    resp = await anon.post(
        "/v1/public/returns",
        json={
            "tracking_number": tracking,
            "postal_code": "95814",
            "reason": "doesnt_fit",
            "items": info["items"],
            "email": "buyer@example.com",
            "notes": "Too small",
        },
    )
    assert resp.status_code == 201, resp.text
    assert resp.json() == {"number": "RMA-1001", "status": "requested"}
    assert last_email("buyer@example.com").subject == "We received your return request RMA-1001"

    # The team sees it, approves it; a second request for the same parcel is refused.
    page = (await client.get("/v1/returns", params={"status": "requested"})).json()
    rr = page["items"][0]
    assert rr["requested_by"] == "buyer" and rr["notes"] == "Too small"
    again = (
        await anon.post(
            "/v1/public/returns/lookup", json={"tracking_number": tracking, "postal_code": "95814"}
        )
    ).json()
    assert again["returnable"] is False and "RMA-1001" in again["not_returnable_reason"]
    approved = await client.post(f"/v1/returns/{rr['id']}/approve")
    assert approved.json()["status"] == "approved" and approved.json()["return_shipment_id"]


async def test_reject_emails_the_buyer(client: AsyncClient, anon: AsyncClient, customer_id: str):
    s = await delivered_shipment(client, customer_id)
    await anon.post(
        "/v1/public/returns",
        json={
            "tracking_number": s["tracking_number"],
            "postal_code": "95814",
            "reason": "no_longer_needed",
            "items": [{"title": "Shipment contents", "quantity": 1}],
            "email": "buyer2@example.com",
        },
    )
    rr = (await client.get("/v1/returns")).json()["items"][0]
    resp = await client.post(f"/v1/returns/{rr['id']}/reject", json={"note": "Final sale item"})
    assert resp.json()["status"] == "rejected"
    mail = last_email("buyer2@example.com")
    assert mail.subject == "About your return request RMA-1001" and "Final sale item" in mail.text


async def test_buyer_items_must_match_the_parcel(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    s = await delivered_shipment(client, customer_id)
    resp = await anon.post(
        "/v1/public/returns",
        json={
            "tracking_number": s["tracking_number"],
            "postal_code": "95814",
            "reason": "other",
            "items": [{"title": "A yacht", "quantity": 1}],
            "email": "b@example.com",
        },
    )
    assert resp.status_code == 400


async def test_international_return_copies_customs(client: AsyncClient, customer_id: str):
    s = await delivered_shipment(client, customer_id, TORONTO)
    rr = (
        await client.post(f"/v1/shipments/{s['id']}/returns", json={"reason": "wrong_item"})
    ).json()
    customs = (await client.get(f"/v1/shipments/{rr['return_shipment_id']}/customs")).json()
    assert customs["required"] is True
    d = customs["declaration"]
    assert d["contents_type"] == "returned_goods" and d["invoice_number"] == "RMA-1001"
    assert len(d["items"]) == 2
