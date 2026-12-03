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
