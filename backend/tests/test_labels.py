"""Rates, labels and tracking through the API, using the built-in test carriers and a UPS
account whose network calls are replaced."""

from decimal import Decimal

from httpx import AsyncClient
from sqlalchemy import select

from app.core.db import open_tenant_session, tenant_db_name
from app.modules.carrier_gateway.adapters.ups import UpsAdapter
from app.modules.carrier_gateway.base import CarrierError, RateQuote
from app.modules.carriers.models import CarrierAccount
from app.modules.shipments.labels import refresh_due_tracking
from tests.conftest import PASSWORD, shipment_payload

ADDRESSED = {
    "pickup": {"line1": "1450 Maritime St", "postal_code": "94607"},
    "delivery": {"line1": "500 J St", "postal_code": "95814", "contact": "Laura Bennett"},
}


async def addressed_shipment(client: AsyncClient, customer_id: str, **extra) -> dict:
    body = shipment_payload(customer_id, length_in=16, width_in=12, height_in=10, **extra)
    body["pickup"].update(ADDRESSED["pickup"])
    body["delivery"].update(ADDRESSED["delivery"])
    resp = await client.post("/v1/shipments", json=body)
    assert resp.status_code == 201, resp.text
    return resp.json()


async def cheapest_test_quote(client: AsyncClient, sid: str) -> dict:
    rates = (await client.post(f"/v1/shipments/{sid}/rates")).json()
    assert rates["quotes"], rates
    return next(q for q in rates["quotes"] if q["test_carrier"])


async def buy(client: AsyncClient, sid: str, quote: dict, key: str | None = None):
    headers = {"Idempotency-Key": key} if key else {}
    return await client.post(
        f"/v1/shipments/{sid}/label",
        json={
            "carrier_account_id": quote["carrier_account_id"],
            "carrier": quote["carrier"],
            "service_code": quote["service_code"],
        },
        headers=headers,
    )


async def test_rates_need_full_addresses(client: AsyncClient, customer_id: str):
    sid = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()["id"]
    resp = await client.post(f"/v1/shipments/{sid}/rates")
    assert resp.status_code == 400
    assert "postal code" in resp.json()["error"]["message"]


async def test_buy_download_void_and_rebuy(client: AsyncClient, customer_id: str):
    s = await addressed_shipment(client, customer_id)
    quote = await cheapest_test_quote(client, s["id"])

    bought = await buy(client, s["id"], quote, key="buy-1")
    assert bought.status_code == 200, bought.text
    label = bought.json()
    assert label["tracking_number"] and label["label_format"] == "PDF"
    assert Decimal(label["rate_amount"]) == Decimal(quote["amount"])
    assert label["status"] == "booked"
    assert any("Label created" in e["description"] for e in label["events"])

    # A retried request (same key) returns the same label instead of buying another.
    again = await buy(client, s["id"], quote, key="buy-1")
    assert again.headers.get("Idempotent-Replayed") == "true"
    assert again.json()["tracking_number"] == label["tracking_number"]
    # A new request for a shipment that already has a label is refused.
    assert (await buy(client, s["id"], quote, key="buy-2")).status_code == 409

    pdf = await client.get(f"/v1/shipments/{s['id']}/label")
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
    assert pdf.headers["content-type"] == "application/pdf"

    voided = (await client.post(f"/v1/shipments/{s['id']}/label/void")).json()
    assert voided["label_voided_at"]
    assert (await client.get(f"/v1/shipments/{s['id']}/label")).status_code == 400

    rebought = await buy(client, s["id"], quote, key="buy-3")
    assert rebought.status_code == 200
    assert rebought.json()["tracking_number"] != label["tracking_number"]


async def test_labels_are_private_to_the_company(
    client: AsyncClient, other_client: AsyncClient, customer_id: str
):
    s = await addressed_shipment(client, customer_id)
    await buy(client, s["id"], await cheapest_test_quote(client, s["id"]))
    assert (await other_client.get(f"/v1/shipments/{s['id']}/label")).status_code == 404


async def test_tracking_refresh_moves_status_and_ignores_duplicates(
    client: AsyncClient, customer_id: str
):
    s = await addressed_shipment(client, customer_id, driver_name="Pat")
    await buy(client, s["id"], await cheapest_test_quote(client, s["id"]))

    first = (await client.post(f"/v1/shipments/{s['id']}/tracking/refresh")).json()
    assert first["status"] == "picked_up"  # assigned -> picked up, from the carrier scan
    scans = [e for e in first["events"] if e["description"] == "Picked up"]
    second = (await client.post(f"/v1/shipments/{s['id']}/tracking/refresh")).json()
    assert len([e for e in second["events"] if e["description"] == "Picked up"]) == len(scans)

    # Moving parcels can't have their label voided any more.
    assert (await client.post(f"/v1/shipments/{s['id']}/label/void")).status_code == 400


async def test_background_poll_refreshes_labelled_shipments(client: AsyncClient, customer_id: str):
    s = await addressed_shipment(client, customer_id, driver_name="Pat")
    await buy(client, s["id"], await cheapest_test_quote(client, s["id"]))
    tenant_id = (await client.get("/v1/auth/me")).json()["organization"]["id"]
    async with open_tenant_session(tenant_db_name(__import__("uuid").UUID(tenant_id))) as session:
        assert await refresh_due_tracking(session) == 1
        assert await refresh_due_tracking(session) == 0  # not due again until the interval passes
    assert (await client.get(f"/v1/shipments/{s['id']}")).json()["status"] == "picked_up"


async def test_viewers_cannot_buy_labels(client: AsyncClient, anon: AsyncClient, customer_id: str):
    from app.core.email import get_dev_mailbox

    s = await addressed_shipment(client, customer_id)
    quote = await cheapest_test_quote(client, s["id"])
    await client.post("/v1/org/invitations", json={"email": "v@example.com", "role": "viewer"})
    token = get_dev_mailbox().messages[0].link.rsplit("/", 1)[1]
    viewer = (
        await anon.post(
            "/v1/auth/invitations/accept", json={"token": token, "password": PASSWORD, "name": "V"}
        )
    ).json()
    headers = {"Authorization": f"Bearer {viewer['access_token']}"}
    resp = await anon.post(
        f"/v1/shipments/{s['id']}/label",
        json={"carrier": quote["carrier"], "service_code": quote["service_code"]},
        headers=headers,
    )
    assert resp.status_code == 403


# ---------------------------------------------------------------- UPS account


UPS_ACCOUNT = {
    "carrier": "ups",
    "name": "UPS sandbox",
    "account_number": "A1B2C3",
    "environment": "sandbox",
    "client_id": "client-id-123",
    "client_secret": "very-secret-value",
}


async def test_connect_ups_account_checks_and_encrypts_credentials(
    client: AsyncClient, customer_id: str, monkeypatch
):
    async def bad(self):
        raise CarrierError("ups", "UPS rejected the credentials: Invalid client")

    monkeypatch.setattr(UpsAdapter, "verify", bad)
    rejected = await client.post("/v1/carrier-accounts", json=UPS_ACCOUNT)
    assert rejected.status_code == 400 and "Invalid client" in rejected.json()["error"]["message"]

    async def ok(self):
        return None

    monkeypatch.setattr(UpsAdapter, "verify", ok)
    created = await client.post("/v1/carrier-accounts", json=UPS_ACCOUNT)
    assert created.status_code == 201, created.text
    account = created.json()
    assert (
        account["account_number_masked"].endswith("2C3")
        and "A1B2" not in account["account_number_masked"]
    )
    assert "client" not in str(account).lower().replace("client_", "")  # no credentials echoed

    listed = (await client.get("/v1/carrier-accounts")).json()
    assert [a["name"] for a in listed["accounts"]] == ["UPS sandbox"]

    # Stored encrypted: the secret never appears in the database row.
    tenant_id = (await client.get("/v1/auth/me")).json()["organization"]["id"]
    async with open_tenant_session(tenant_db_name(__import__("uuid").UUID(tenant_id))) as session:
        row = await session.scalar(select(CarrierAccount))
        assert (
            "very-secret-value" not in row.credentials_enc
            and "client-id-123" not in row.credentials_enc
        )

    # UPS quotes appear next to the test carriers, tied to the account.
    async def rate(self, request):
        return [
            RateQuote(
                carrier="ups",
                service="UPS Ground",
                service_code="03",
                amount=Decimal("14.95"),
                currency="USD",
                transit_days=1,
                quote_id="q",
            )
        ]

    monkeypatch.setattr(UpsAdapter, "rate", rate)
    s = await addressed_shipment(client, customer_id)
    rates = (await client.post(f"/v1/shipments/{s['id']}/rates")).json()
    ups_quote = rates["quotes"][0]  # real carriers are listed first
    assert ups_quote["carrier_account_id"] == account["id"] and ups_quote["test_carrier"] is False

    assert (await client.delete(f"/v1/carrier-accounts/{account['id']}")).status_code == 204
    assert (await client.get("/v1/carrier-accounts")).json()["accounts"] == []


async def test_only_admins_manage_carrier_accounts(client: AsyncClient, anon: AsyncClient):
    from app.core.email import get_dev_mailbox

    await client.post("/v1/org/invitations", json={"email": "d@example.com", "role": "dispatcher"})
    token = get_dev_mailbox().messages[0].link.rsplit("/", 1)[1]
    d = (
        await anon.post(
            "/v1/auth/invitations/accept", json={"token": token, "password": PASSWORD, "name": "D"}
        )
    ).json()
    resp = await anon.post(
        "/v1/carrier-accounts",
        json=UPS_ACCOUNT,
        headers={"Authorization": f"Bearer {d['access_token']}"},
    )
    assert resp.status_code == 403


async def test_connect_fedex_with_separate_track_keys(client: AsyncClient, monkeypatch):
    from app.core.crypto import unseal_json
    from app.modules.carrier_gateway.adapters.fedex import FedexAdapter
    from app.modules.carriers.service import PURPOSE, adapter_for

    async def ok(self):
        assert self._keys["track"] == ("track-id", "track-secret")

    monkeypatch.setattr(FedexAdapter, "verify", ok)
    created = await client.post(
        "/v1/carrier-accounts",
        json={
            "carrier": "fedex",
            "name": "FedEx sandbox",
            "account_number": "740561073",
            "environment": "sandbox",
            "client_id": "fedex-client",
            "client_secret": "fedex-secret",
            "track_client_id": "track-id",
            "track_client_secret": "track-secret",
            "label_format": "ZPL",
        },
    )
    assert created.status_code == 201, created.text
    account = created.json()
    assert account["carrier"] == "fedex" and account["account_number_masked"].endswith("073")
    assert "track-secret" not in created.text

    tenant_id = (await client.get("/v1/auth/me")).json()["organization"]["id"]
    async with open_tenant_session(tenant_db_name(__import__("uuid").UUID(tenant_id))) as session:
        row = await session.scalar(select(CarrierAccount))
        assert "track-secret" not in row.credentials_enc
        creds = unseal_json(row.credentials_enc, PURPOSE)
        assert creds["track_client_id"] == "track-id"
        assert isinstance(adapter_for(row), FedexAdapter)


async def test_usps_needs_crid_and_mid_and_stores_them_encrypted(client: AsyncClient, monkeypatch):
    from app.core.crypto import unseal_json
    from app.modules.carrier_gateway.adapters.usps import UspsAdapter
    from app.modules.carriers.service import PURPOSE, adapter_for

    async def ok(self):
        return None

    monkeypatch.setattr(UspsAdapter, "verify", ok)
    account = {
        "carrier": "usps",
        "name": "USPS",
        "account_number": "1000405525",
        "client_id": "usps-key",
        "client_secret": "usps-secret",
    }
    missing = await client.post("/v1/carrier-accounts", json=account)
    assert missing.status_code == 422 and "CRID" in missing.text

    created = await client.post(
        "/v1/carrier-accounts", json=account | {"crid": "56982563", "mid": "903110981"}
    )
    assert created.status_code == 201, created.text
    tenant_id = (await client.get("/v1/auth/me")).json()["organization"]["id"]
    async with open_tenant_session(tenant_db_name(__import__("uuid").UUID(tenant_id))) as session:
        row = await session.scalar(select(CarrierAccount))
        creds = unseal_json(row.credentials_enc, PURPOSE)
        assert creds["crid"] == "56982563" and "manifest_mid" not in creds
        adapter = adapter_for(row)
        assert isinstance(adapter, UspsAdapter) and adapter.manifest_mid == "903110981"
