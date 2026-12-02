"""Lanewise credit: card top-ups through a fake Stripe, label fees, refunds on void, the
low-credit email and Stripe's signed webhook."""

import json
import time
from urllib.parse import parse_qsl

import httpx
import pytest
from httpx import AsyncClient

from app.core.config import get_settings
from app.core.email import get_dev_mailbox
from app.modules.billing import stripe
from tests.test_labels import addressed_shipment, buy, cheapest_test_quote

WHSEC = "whsec_test_secret"


class FakeStripe:
    """Stripe's Checkout API: sessions are created unpaid and paid with `pay()`."""

    def __init__(self):
        self.sessions: dict[str, dict] = {}
        self.created: list[dict] = []

    def pay(self, sid: str) -> dict:
        self.sessions[sid]["payment_status"] = "paid"
        self.sessions[sid]["status"] = "complete"
        return self.sessions[sid]

    def handler(self, request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"].startswith("Basic ")
        path = request.url.path
        if request.method == "POST" and path == "/v1/checkout/sessions":
            form = dict(parse_qsl(request.content.decode()))
            self.created.append(form)
            sid = f"cs_test_{len(self.sessions) + 1:04d}"
            self.sessions[sid] = {
                "id": sid,
                "url": f"https://checkout.stripe.com/c/pay/{sid}",
                "payment_status": "unpaid",
                "status": "open",
                "amount_total": int(form["line_items[0][price_data][unit_amount]"]),
                "metadata": {k[9:-1]: v for k, v in form.items() if k.startswith("metadata[")},
                "invoice": {"id": "in_1", "hosted_invoice_url": "https://invoice.stripe.com/i/1"},
            }
            return httpx.Response(200, json=self.sessions[sid])
        if request.method == "GET" and path.startswith("/v1/checkout/sessions/"):
            sid = path.rsplit("/", 1)[1]
            if sid not in self.sessions:
                return httpx.Response(404, json={"error": {"message": "No such session"}})
            return httpx.Response(200, json=self.sessions[sid])
        return httpx.Response(404, json={"error": {"message": "unexpected"}})


@pytest.fixture
def fake_stripe(monkeypatch):
    monkeypatch.setenv("STRIPE_SECRET", "sk_test_fake")
    monkeypatch.setenv("STRIPE_WEBHOOK_SECRET", WHSEC)
    monkeypatch.setenv("LABEL_FEE", "0.05")
    get_settings.cache_clear()
    fake = FakeStripe()
    monkeypatch.setattr(
        stripe, "HTTP", httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))
    )
    yield fake
    get_settings.cache_clear()


async def _add_credit(client: AsyncClient, fake: FakeStripe, amount: str) -> dict:
    url = (await client.post("/v1/billing/credit/checkout", json={"amount": amount})).json()["url"]
    sid = url.rsplit("/", 1)[1]
    fake.pay(sid)
    return (await client.post("/v1/billing/credit/confirm", json={"session_id": sid})).json()


async def test_fees_are_off_by_default(client: AsyncClient, customer_id: str):
    s = await addressed_shipment(client, customer_id)
    rates = (await client.post(f"/v1/shipments/{s['id']}/rates")).json()
    assert rates["credit"] is None
    quote = next(q for q in rates["quotes"] if q["test_carrier"])
    assert (await buy(client, s["id"], quote)).status_code == 200
    w = (await client.get("/v1/billing/wallet")).json()
    assert w["label_fee"] == "0.00" and w["labels_left"] is None and w["entries"] == []
    assert w["can_add_credit"] is False


async def test_credit_fee_refund_and_low_credit_email(
    client: AsyncClient, customer_id: str, fake_stripe: FakeStripe
):
    s = await addressed_shipment(client, customer_id)
    quote = await cheapest_test_quote(client, s["id"])
    rates = (await client.post(f"/v1/shipments/{s['id']}/rates")).json()
    assert rates["credit"] == {"fee": "0.05", "balance": "0.00", "currency": "USD", "enough": False}

    # No credit: stopped before the carrier is asked, so no label is bought.
    blocked = await buy(client, s["id"], quote)
    assert blocked.status_code == 402 and "Settings › Billing" in blocked.json()["error"]["message"]
    assert (await client.get(f"/v1/shipments/{s['id']}")).json()["tracking_number"] in ("", None)

    # Out-of-range amounts never reach Stripe.
    too_small = await client.post("/v1/billing/credit/checkout", json={"amount": "5"})
    assert too_small.status_code == 400 and fake_stripe.created == []

    done = await _add_credit(client, fake_stripe, "25.00")
    assert done["status"] == "added" and done["amount"] == "25.00"
    assert done["wallet"]["balance"] == "25.00" and done["wallet"]["labels_left"] == 500
    form = fake_stripe.created[0]
    assert form["mode"] == "payment" and form["line_items[0][price_data][unit_amount]"] == "2500"
    assert form["success_url"].endswith("/settings/billing?credit={CHECKOUT_SESSION_ID}")
    assert form["customer_email"] == "owner@a.example.com"
    # Coming back twice adds it once.
    sid = next(iter(fake_stripe.sessions))
    again = (await client.post("/v1/billing/credit/confirm", json={"session_id": sid})).json()
    assert again["status"] == "already_added" and again["wallet"]["balance"] == "25.00"

    # Alert at $25: the first fee takes the balance under it and admins are emailed.
    await client.patch("/v1/billing/wallet", json={"low_balance_alert": "25.00"})
    bought = await buy(client, s["id"], quote)
    assert bought.status_code == 200, bought.text
    tracking = bought.json()["tracking_number"]
    w = (await client.get("/v1/billing/wallet")).json()
    assert w["balance"] == "24.95" and w["month_labels"] == 1 and w["month_fees"] == "0.05"
    fee = w["entries"][0]
    assert (
        fee["kind"] == "label_fee" and fee["amount"] == "-0.05" and tracking in fee["description"]
    )
    [mail] = [m for m in get_dev_mailbox().messages if "credit is low" in m.subject]
    assert mail.to == "owner@a.example.com" and mail.link.endswith("/settings/billing")

    # Voiding gives the fee back; buying again takes it again.
    assert (await client.post(f"/v1/shipments/{s['id']}/label/void")).status_code == 200
    w = (await client.get("/v1/billing/wallet")).json()
    assert w["balance"] == "25.00" and w["entries"][0]["kind"] == "label_refund"
    assert w["month_labels"] == 0 and w["month_fees"] == "0.00"
    assert (await buy(client, s["id"], quote)).status_code == 200
    assert (await client.get("/v1/billing/wallet")).json()["balance"] == "24.95"
    credit = (await client.get("/v1/billing/wallet")).json()["entries"][-1]
    assert credit["kind"] == "credit" and credit["receipt_url"].startswith("https://invoice")


async def test_webhook_credits_once_and_checks_the_signature(
    client: AsyncClient, anon: AsyncClient, fake_stripe: FakeStripe
):
    url = (await client.post("/v1/billing/credit/checkout", json={"amount": "40"})).json()["url"]
    session = fake_stripe.pay(url.rsplit("/", 1)[1])
    body = json.dumps({"type": "checkout.session.completed", "data": {"object": session}}).encode()
    ts = int(time.time())

    bad = await anon.post(
        "/v1/billing/stripe/webhook",
        content=body,
        headers={"stripe-signature": stripe.sign(body, "whsec_wrong", ts)},
    )
    assert bad.status_code == 400
    assert (await client.get("/v1/billing/wallet")).json()["balance"] == "0.00"

    for _ in range(2):  # Stripe retries; the credit is added once
        ok = await anon.post(
            "/v1/billing/stripe/webhook",
            content=body,
            headers={"stripe-signature": stripe.sign(body, WHSEC, ts)},
        )
        assert ok.status_code == 200
    w = (await client.get("/v1/billing/wallet")).json()
    assert w["balance"] == "40.00" and len(w["entries"]) == 1
    assert w["entries"][0]["created_by_name"] == "Test Owner"
    # The browser coming back afterwards doesn't add it again.
    sid = session["id"]
    back = (await client.post("/v1/billing/credit/confirm", json={"session_id": sid})).json()
    assert back["status"] == "already_added" and back["wallet"]["balance"] == "40.00"


async def test_other_companies_cannot_claim_a_payment(
    client: AsyncClient, other_client: AsyncClient, fake_stripe: FakeStripe
):
    url = (await client.post("/v1/billing/credit/checkout", json={"amount": "10"})).json()["url"]
    sid = url.rsplit("/", 1)[1]
    fake_stripe.pay(sid)
    stolen = await other_client.post("/v1/billing/credit/confirm", json={"session_id": sid})
    assert stolen.status_code == 404
    assert (await other_client.get("/v1/billing/wallet")).json()["balance"] == "0.00"
    unpaid_url = (await client.post("/v1/billing/credit/checkout", json={"amount": "10"})).json()
    pending = await client.post(
        "/v1/billing/credit/confirm", json={"session_id": unpaid_url["url"].rsplit("/", 1)[1]}
    )
    assert pending.json()["status"] == "pending" and pending.json()["wallet"]["balance"] == "0.00"
