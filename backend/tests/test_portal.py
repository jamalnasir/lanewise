"""Customer portal: staff invite a customer's people; they set a password from the emailed
link and see only that customer's shipments, store orders and stock. Portal tokens work
nowhere else, and staff tokens don't work in the portal."""

import re

import pytest
from httpx import AsyncClient

from app.core.email import get_dev_mailbox
from app.core.ratelimit import login_limiter
from tests.conftest import PASSWORD
from tests.test_inbox import _customer, _shipment
from tests.test_sales_channels import WOO, channel
from tests.test_warehouse import product, receive, warehouse, woo  # noqa: F401  (fixture)

NEW_PASSWORD = "portal-pass-2026!"


async def _slug(client: AsyncClient) -> str:
    return (await client.get("/v1/auth/me")).json()["organization"]["slug"]


def _link(to: str) -> str:
    msg = [m for m in get_dev_mailbox().messages if m.to == to][-1]
    return re.search(r"/portal/set-password/([\w-]+)", msg.link or "").group(1)


async def _portal_user(client: AsyncClient, anon: AsyncClient, customer_id: str, email: str) -> str:
    """Invites `email` for the customer and sets the password; returns a portal token."""
    r = await client.post(
        f"/v1/customers/{customer_id}/portal-users", json={"email": email, "name": "Dana Ruiz"}
    )
    assert r.status_code == 201, r.text
    done = await anon.post(f"/v1/portal/links/{_link(email)}", json={"password": NEW_PASSWORD})
    assert done.status_code == 200, done.text
    return done.json()["access_token"]


def _as(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


async def test_invite_set_password_and_see_only_own_shipments(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    login_limiter.reset()
    other = await _customer(client)
    mine = await _shipment(client, customer_id, "assigned")
    theirs = await _shipment(client, other["id"], "assigned")

    r = await client.post(
        f"/v1/customers/{customer_id}/portal-users",
        json={"email": "Dana@Retail.example", "name": "Dana Ruiz"},
    )
    assert r.status_code == 201, r.text
    assert (r.json()["email"], r.json()["has_password"]) == ("dana@retail.example", False)
    token = _link("dana@retail.example")
    preview = (await anon.get(f"/v1/portal/links/{token}")).json()
    assert (preview["company"], preview["purpose"]) == ("Company A", "invite")
    weak = await anon.post(f"/v1/portal/links/{token}", json={"password": "short"})
    assert weak.status_code == 422
    done = await anon.post(f"/v1/portal/links/{token}", json={"password": NEW_PASSWORD})
    assert done.status_code == 200 and done.json()["slug"] == await _slug(client)
    access = done.json()["access_token"]
    assert (await anon.get(f"/v1/portal/links/{token}")).status_code == 404  # used once

    me = (await anon.get("/v1/portal/me", headers=_as(access))).json()
    assert (me["customer_name"], me["company"], me["name"]) == (
        "Test Retail",
        "Company A",
        "Dana Ruiz",
    )

    # Portal tokens open nothing else; staff tokens and no token don't open the portal.
    assert (await anon.get("/v1/shipments", headers=_as(access))).status_code == 401
    assert (await anon.get("/v1/auth/me", headers=_as(access))).status_code == 401
    assert (await client.get("/v1/portal/me")).status_code == 401
    assert (await anon.get("/v1/portal/me")).status_code == 401

    page = (await anon.get("/v1/portal/shipments", headers=_as(access))).json()
    assert [s["number"] for s in page["items"]] == [mine["number"]] and page["total"] == 1
    detail = await anon.get(f"/v1/portal/shipments/{mine['id']}", headers=_as(access))
    assert detail.status_code == 200
    d = detail.json()
    assert d["tracking_url"].startswith("http") and "/track/" in d["tracking_url"]
    assert not {"rate_amount", "driver_name", "special_instructions", "status_note"} & set(d)
    assert [e["description"] for e in d["events"]][0] == "Scheduled for pickup"
    other_one = await anon.get(f"/v1/portal/shipments/{theirs['id']}", headers=_as(access))
    assert other_one.status_code == 404
    overview = (await anon.get("/v1/portal/overview", headers=_as(access))).json()
    assert overview["active_shipments"] == 1

    # Signing in again, signing out, and wrong passwords.
    slug = await _slug(client)
    bad = await anon.post(
        f"/v1/portal/companies/{slug}/login",
        json={"email": "dana@retail.example", "password": "wrong-password"},
    )
    assert bad.status_code == 400
    # A staff member's own password doesn't open the portal.
    staff = await anon.post(
        f"/v1/portal/companies/{slug}/login",
        json={"email": "owner@a.example.com", "password": PASSWORD},
    )
    assert staff.status_code == 400
    again = await anon.post(
        f"/v1/portal/companies/{slug}/login",
        json={"email": "DANA@retail.example", "password": NEW_PASSWORD},
    )
    assert again.status_code == 200
    second = again.json()["access_token"]
    await anon.post("/v1/portal/logout", headers=_as(second))
    assert (await anon.get("/v1/portal/me", headers=_as(second))).status_code == 401
    assert (await anon.get("/v1/portal/me", headers=_as(access))).status_code == 200


async def test_removing_access_ends_it_at_once(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    login_limiter.reset()
    access = await _portal_user(client, anon, customer_id, "lee@retail.example")
    users = (await client.get(f"/v1/customers/{customer_id}/portal-users")).json()
    (u,) = users
    assert u["has_password"] and u["last_login_at"] and u["invited_by"]
    again = await client.post(
        f"/v1/customers/{customer_id}/portal-users", json={"email": "lee@retail.example"}
    )
    assert again.status_code == 409  # already has access

    gone = await client.delete(f"/v1/customers/{customer_id}/portal-users/{u['id']}")
    assert gone.status_code == 200 and gone.json()["is_active"] is False
    assert (await anon.get("/v1/portal/me", headers=_as(access))).status_code == 401
    slug = await _slug(client)
    login = await anon.post(
        f"/v1/portal/companies/{slug}/login",
        json={"email": "lee@retail.example", "password": NEW_PASSWORD},
    )
    assert login.status_code == 400
    # Giving it back takes a new link; the old password doesn't come back with it.
    back = await client.post(
        f"/v1/customers/{customer_id}/portal-users", json={"email": "lee@retail.example"}
    )
    assert back.status_code == 201 and back.json()["has_password"] is False
    login = await anon.post(
        f"/v1/portal/companies/{slug}/login",
        json={"email": "lee@retail.example", "password": NEW_PASSWORD},
    )
    assert login.status_code == 400
    audit = (await client.get("/v1/audit")).text
    assert "portal access" in audit


async def test_forgot_password_sends_a_link_only_to_people_with_access(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    login_limiter.reset()
    await _portal_user(client, anon, customer_id, "kim@retail.example")
    slug = await _slug(client)
    get_dev_mailbox().messages.clear()
    for email in ("kim@retail.example", "nobody@retail.example"):
        r = await anon.post(f"/v1/portal/companies/{slug}/forgot-password", json={"email": email})
        assert r.status_code == 204
    assert [m.to for m in get_dev_mailbox().messages] == ["kim@retail.example"]
    token = _link("kim@retail.example")
    assert (await anon.get(f"/v1/portal/links/{token}")).json()["purpose"] == "reset"
    r = await anon.post(f"/v1/portal/links/{token}", json={"password": "another-pass-2026"})
    assert r.status_code == 200


@pytest.mark.usefixtures("woo")
async def test_stock_and_store_orders_for_their_products_only(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    login_limiter.reset()
    w = await warehouse(client)
    p = await product(client, customer_id, low_stock_at=2)
    await receive(client, p["id"], w["bins"]["A-01-01"], 5)
    other = await _customer(client)
    await product(client, other["id"], sku="OTHER-1")
    made = await client.post(
        "/v1/sales-channels",
        json=channel(
            customer_id,
            "woocommerce",
            WOO,
            {"consumer_key": "ck_good", "consumer_secret": "cs_good"},
        ),
    )
    assert made.status_code == 201, made.text
    access = await _portal_user(client, anon, customer_id, "ops@retail.example")

    (row,) = (await anon.get("/v1/portal/stock", headers=_as(access))).json()
    assert (row["sku"], row["on_hand"], row["reserved"], row["available"]) == ("MUG-1", 5, 4, 1)
    assert row["low_stock"] is True and row["warehouses"] == [{"warehouse": "OAK DC", "on_hand": 5}]
    low = (await anon.get("/v1/portal/stock?low_stock=true", headers=_as(access))).json()
    assert [x["sku"] for x in low] == ["MUG-1"]

    orders = (await anon.get("/v1/portal/orders?status=open", headers=_as(access))).json()
    assert orders["total"] == 2
    assert {i["sku"] for o in orders["items"] for i in o["items"]} == {"MUG-1"}
    overview = (await anon.get("/v1/portal/overview", headers=_as(access))).json()
    assert (overview["open_orders"], overview["products"], overview["low_stock"]) == (2, 1, 1)

    # Someone at the other customer sees none of it.
    theirs = await _portal_user(client, anon, other["id"], "buyer@harbor.example")
    assert (await anon.get("/v1/portal/orders", headers=_as(theirs))).json()["total"] == 0
    assert [x["sku"] for x in (await anon.get("/v1/portal/stock", headers=_as(theirs))).json()] == [
        "OTHER-1"
    ]


async def test_only_operators_give_access_and_companies_stay_apart(
    client: AsyncClient, other_client: AsyncClient, anon: AsyncClient, customer_id: str
):
    key = (await client.post("/v1/api-keys", json={"name": "ro", "access": "read"})).json()[
        "secret"
    ]
    ro = {"Authorization": f"Bearer {key}"}
    assert (
        await anon.get(f"/v1/customers/{customer_id}/portal-users", headers=ro)
    ).status_code == 200
    invite = await anon.post(
        f"/v1/customers/{customer_id}/portal-users", json={"email": "x@y.example"}, headers=ro
    )
    assert invite.status_code == 403
    assert (await other_client.get(f"/v1/customers/{customer_id}/portal-users")).status_code == 404
    unknown = await anon.post(
        "/v1/portal/companies/no-such-company/login", json={"email": "a@b.example", "password": "x"}
    )
    assert unknown.status_code == 400


async def test_documents_label_and_csv_exports(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    import base64

    from tests.test_labels import addressed_shipment, buy, cheapest_test_quote

    login_limiter.reset()
    other = await _customer(client)
    mine = await addressed_shipment(client, customer_id)
    theirs = await _shipment(client, other["id"], "assigned")
    pdf = base64.b64encode(b"%PDF-1.4 test").decode()
    ids = {}
    for kind, sid in (
        ("proof_of_delivery", mine["id"]),
        ("bill_of_lading", mine["id"]),
        ("invoice", mine["id"]),  # a freight invoice: prices, never shown
        ("proof_of_delivery", theirs["id"]),
    ):
        r = await client.post(
            "/v1/documents",
            json={
                "kind": kind,
                "filename": f"{kind}.pdf",
                "content_type": "application/pdf",
                "data_base64": pdf,
                "shipment_id": sid,
            },
        )
        assert r.status_code == 201, r.text
        ids[(kind, sid)] = r.json()["id"]
    label = await buy(client, mine["id"], await cheapest_test_quote(client, mine["id"]))
    assert label.status_code == 200, label.text
    access = await _portal_user(client, anon, customer_id, "docs@retail.example")

    d = (await anon.get(f"/v1/portal/shipments/{mine['id']}", headers=_as(access))).json()
    assert sorted(x["kind"] for x in d["documents"]) == ["bill_of_lading", "proof_of_delivery"]
    assert d["has_label"] is True
    pod = ids[("proof_of_delivery", mine["id"])]
    got = await anon.get(f"/v1/portal/shipments/{mine['id']}/documents/{pod}", headers=_as(access))
    assert got.status_code == 200 and got.content.startswith(b"%PDF")
    assert "private" in got.headers["cache-control"]
    freight = ids[("invoice", mine["id"])]
    hidden = await anon.get(
        f"/v1/portal/shipments/{mine['id']}/documents/{freight}", headers=_as(access)
    )
    assert hidden.status_code == 404
    # Another customer's document, even through this customer's shipment URL, is a 404.
    foreign = ids[("proof_of_delivery", theirs["id"])]
    for url in (
        f"/v1/portal/shipments/{mine['id']}/documents/{foreign}",
        f"/v1/portal/shipments/{theirs['id']}/documents/{foreign}",
        f"/v1/portal/shipments/{theirs['id']}/label",
    ):
        assert (await anon.get(url, headers=_as(access))).status_code == 404, url
    lbl = await anon.get(f"/v1/portal/shipments/{mine['id']}/label", headers=_as(access))
    assert lbl.status_code == 200 and lbl.content
    assert (
        await anon.get(f"/v1/portal/shipments/{mine['id']}/commercial-invoice", headers=_as(access))
    ).status_code == 404  # domestic: no customs

    csv_text = (await anon.get("/v1/portal/shipments.csv", headers=_as(access))).text
    lines = csv_text.strip().splitlines()
    assert lines[0].startswith("Shipment,Your reference,Status") and len(lines) == 2
    assert mine["number"] in lines[1] and theirs["number"] not in csv_text
    stock_csv = await anon.get("/v1/portal/stock.csv", headers=_as(access))
    assert stock_csv.status_code == 200 and stock_csv.text.startswith("SKU,Product")
    assert "attachment" in stock_csv.headers["content-disposition"]


async def test_portal_uses_the_customer_facing_name_and_branding(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    from tests.test_workspace_settings import PNG

    login_limiter.reset()
    slug = await _slug(client)
    plain = (await anon.get(f"/v1/portal/companies/{slug}")).json()
    assert plain["company"] == "Company A" and plain["brand"]["color"] == ""
    assert plain["brand"]["logo_version"] == ""
    assert (await anon.get(f"/v1/portal/companies/{slug}/logo")).status_code == 404

    too_light = await client.put("/v1/company", json={"brand_color": "#ffee99"})
    assert too_light.status_code == 422 and "darker" in too_light.text
    saved = await client.put(
        "/v1/company",
        json={
            "sender_name": "Acme Dispatch",
            "brand_color": "#0B5FFF",
            "phone": "(510) 555-0100",
            "reply_to": "help@acme.example",
        },
    )
    assert saved.status_code == 200 and saved.json()["brand_color"] == "#0b5fff"
    up = await client.put(
        "/v1/company/logo",
        json={"filename": "logo.png", "content_type": "image/png", "data_base64": PNG},
    )
    assert up.status_code == 200

    company = (await anon.get(f"/v1/portal/companies/{slug}")).json()
    assert company["company"] == "Acme Dispatch"
    assert company["brand"]["color"] == "#0b5fff" and company["brand"]["logo_version"]
    assert (company["brand"]["phone"], company["brand"]["email"]) == (
        "(510) 555-0100",
        "help@acme.example",
    )
    logo = await anon.get(f"/v1/portal/companies/{slug}/logo")
    assert logo.status_code == 200 and logo.headers["content-type"] == "image/png"

    access = await _portal_user(client, anon, customer_id, "brand@retail.example")
    invite = [m for m in get_dev_mailbox().messages if m.to == "brand@retail.example"][-1]
    assert invite.from_name == "Acme Dispatch" and invite.reply_to == "help@acme.example"
    assert "Acme Dispatch" in invite.subject
    me = (await anon.get("/v1/portal/me", headers=_as(access))).json()
    assert me["company"] == "Acme Dispatch" and me["brand"]["color"] == "#0b5fff"

    # The public tracking page carries the same branding.
    s = await _shipment(client, customer_id, "assigned")
    token = s["share_url"].rsplit("/track/", 1)[1]
    public = (await anon.get(f"/v1/public/track/{token}")).json()
    assert public["company"] == "Acme Dispatch" and public["brand_color"] == "#0b5fff"
    assert public["logo_version"] == company["brand"]["logo_version"]
    assert (await anon.get(f"/v1/public/track/{token}/logo")).status_code == 200
    assert (await anon.get("/v1/public/track/not-a-token/logo")).status_code == 404


DELIVERED = ("assigned", "picked_up", "in_transit", "out_for_delivery", "delivered")


async def test_customers_request_returns_for_delivered_shipments(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    login_limiter.reset()
    other = await _customer(client)
    done = await _shipment(client, customer_id, *DELIVERED)
    moving = await _shipment(client, customer_id, "assigned")
    theirs = await _shipment(client, other["id"], *DELIVERED)
    access = await _portal_user(client, anon, customer_id, "returns@retail.example")

    d = (await anon.get(f"/v1/portal/shipments/{done['id']}", headers=_as(access))).json()
    assert d["can_request_return"] is True and d["return_window_ends"] and d["returns"] == []
    assert d["returnable_items"]
    not_yet = (await anon.get(f"/v1/portal/shipments/{moving['id']}", headers=_as(access))).json()
    assert not_yet["can_request_return"] is False

    r = await anon.post(
        f"/v1/portal/shipments/{done['id']}/returns",
        json={"reason": "damaged", "notes": "Two cartons crushed"},
        headers=_as(access),
    )
    assert r.status_code == 201, r.text
    assert r.json()["status"] == "requested" and r.json()["number"].startswith("RMA-")
    again = await anon.post(
        f"/v1/portal/shipments/{done['id']}/returns", json={"reason": "other"}, headers=_as(access)
    )
    assert again.status_code == 409
    early = await anon.post(
        f"/v1/portal/shipments/{moving['id']}/returns",
        json={"reason": "other"},
        headers=_as(access),
    )
    assert early.status_code == 400
    foreign = await anon.post(
        f"/v1/portal/shipments/{theirs['id']}/returns",
        json={"reason": "other"},
        headers=_as(access),
    )
    assert foreign.status_code == 404

    after = (await anon.get(f"/v1/portal/shipments/{done['id']}", headers=_as(access))).json()
    assert after["can_request_return"] is False and after["returns"][0]["reason"] == "damaged"
    staff = (await client.get("/v1/returns", params={"status": "requested"})).json()["items"]
    mine = next(x for x in staff if x["number"] == r.json()["number"])
    assert mine["requested_by"] == "customer" and mine["contact_email"] == "returns@retail.example"


def _stop(name: str, city: str, hours: int) -> dict:
    from datetime import timedelta

    from app.core.db import utcnow

    start = utcnow() + timedelta(hours=hours)
    return {
        "name": name,
        "line1": "1450 Maritime St",
        "city": city,
        "region": "CA",
        "postal_code": "94607",
        "window_start": start.isoformat(),
        "window_end": (start + timedelta(hours=2)).isoformat(),
    }


async def test_booking_requests_are_booked_or_declined_by_the_team(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    login_limiter.reset()
    other = await _customer(client)
    access = await _portal_user(client, anon, customer_id, "book@retail.example")
    theirs = await _portal_user(client, anon, other["id"], "book@harbor.example")
    body = {
        "customer_reference": "PO-777",
        "pickup": _stop("Retail DC", "Oakland", 24),
        "delivery": _stop("Retail Store 12", "Sacramento", 30),
        "pallets": 4,
        "weight_lb": 1800,
        "commodity": "Apparel",
        "notes": "Dock 3, call ahead",
    }
    made = await anon.post("/v1/portal/booking-requests", json=body, headers=_as(access))
    assert made.status_code == 201, made.text
    req = made.json()
    assert req["status"] == "pending" and req["number"].startswith("BR-")
    past = {**body, "pickup": _stop("Retail DC", "Oakland", -48)}
    assert (
        await anon.post("/v1/portal/booking-requests", json=past, headers=_as(access))
    ).status_code == 422
    overview = (await anon.get("/v1/portal/overview", headers=_as(access))).json()
    assert overview["pending_requests"] == 1
    # Someone at another customer can't see or withdraw it.
    assert (await anon.get("/v1/portal/booking-requests", headers=_as(theirs))).json()["total"] == 0
    assert (
        await anon.post(f"/v1/portal/booking-requests/{req['id']}/cancel", headers=_as(theirs))
    ).status_code == 404

    page = (await client.get("/v1/booking-requests")).json()
    assert page["pending"] == 1 and page["items"][0]["customer_name"] == "Test Retail"
    assert page["items"][0]["requested_by_email"] == "book@retail.example"
    no_note = await client.post(f"/v1/booking-requests/{req['id']}/decline", json={"note": " "})
    assert no_note.status_code == 400
    booked = await client.post(f"/v1/booking-requests/{req['id']}/book")
    assert booked.status_code == 200, booked.text
    assert booked.json()["status"] == "booked" and booked.json()["shipment_number"]
    s = (await client.get(f"/v1/shipments/{booked.json()['shipment_id']}")).json()
    assert (s["status"], s["customer_reference"], s["weight_lb"], s["pallets"]) == (
        "booked",
        "PO-777",
        1800,
        4,
    )
    assert s["special_instructions"] == "Dock 3, call ahead"
    twice = await client.post(f"/v1/booking-requests/{req['id']}/book")
    assert twice.status_code == 400

    mine = (await anon.get("/v1/portal/booking-requests", headers=_as(access))).json()["items"]
    assert mine[0]["status"] == "booked" and mine[0]["shipment_number"] == s["number"]
    listed = (await anon.get("/v1/portal/shipments", headers=_as(access))).json()
    assert s["number"] in [x["number"] for x in listed["items"]]

    # A second request: withdrawn by the customer, then one declined by the team.
    r2 = (await anon.post("/v1/portal/booking-requests", json=body, headers=_as(access))).json()
    gone = await anon.post(f"/v1/portal/booking-requests/{r2['id']}/cancel", headers=_as(access))
    assert gone.json()["status"] == "cancelled"
    r3 = (await anon.post("/v1/portal/booking-requests", json=body, headers=_as(access))).json()
    no = await client.post(
        f"/v1/booking-requests/{r3['id']}/decline", json={"note": "No trucks that day"}
    )
    assert no.json()["status"] == "declined"
    seen = (await anon.get("/v1/portal/booking-requests", headers=_as(access))).json()["items"]
    assert seen[0]["decision_note"] == "No trucks that day"
    audit = (await client.get("/v1/audit")).text
    assert "Booked a customer" in audit
