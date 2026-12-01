"""Company profile and locations, notifications, billing usage, and the audit log."""

import base64
from datetime import UTC, datetime, timedelta

from httpx import AsyncClient

from app.core.email import get_dev_mailbox
from app.entrypoints import worker
from tests.conftest import shipment_payload

PNG = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 64).decode()


async def test_company_profile_logo_and_locations(client: AsyncClient):
    c = (await client.get("/v1/company")).json()
    assert c["name"] == "Company A" and c["distance_unit"] == "mi" and c["locations"] == []
    resp = await client.put(
        "/v1/company",
        json={
            "legal_name": "Company A, Inc.",
            "usdot_number": "3184207",
            "mc_number": "MC-1120458",
            "time_zone": "America/Chicago",
            "distance_unit": "km",
            "service_area": ["Alameda", " alameda ", "Solano"],
            "sender_name": "Company A Dispatch",
            "reply_to": "dispatch@a.example",
            "opens_at": "06:00",
        },
    )
    assert resp.status_code == 200, resp.text
    c = resp.json()
    assert c["legal_name"] == "Company A, Inc." and c["service_area"] == ["Alameda", "Solano"]
    bad = await client.put("/v1/company", json={"time_zone": "Mars/Base"})
    assert bad.status_code == 422

    assert (await client.get("/v1/company/logo")).status_code == 404
    up = await client.put(
        "/v1/company/logo",
        json={"filename": "logo.png", "content_type": "image/png", "data_base64": PNG},
    )
    assert up.status_code == 200 and up.json()["has_logo"]
    logo = await client.get("/v1/company/logo")
    assert logo.status_code == 200 and logo.headers["content-type"] == "image/png"
    svg = await client.put(
        "/v1/company/logo",
        json={"filename": "x.svg", "content_type": "image/svg+xml", "data_base64": PNG},
    )
    assert svg.status_code == 400

    await client.post("/v1/vehicles", json={"code": "V-1", "home_base": "Oakland DC"})
    a = (
        await client.post(
            "/v1/company/locations",
            json={"name": "Oakland DC", "city": "Oakland", "docks": 12, "is_headquarters": True},
        )
    ).json()
    b = (
        await client.post(
            "/v1/company/locations", json={"name": "Sacramento Hub", "is_headquarters": True}
        )
    ).json()
    locs = {loc["name"]: loc for loc in b["locations"]}
    assert locs["Sacramento Hub"]["is_headquarters"] and not locs["Oakland DC"]["is_headquarters"]
    assert locs["Oakland DC"]["vehicles"] == 1 and a["vehicles_total"] == 1
    oak = locs["Oakland DC"]["id"]
    after = (await client.delete(f"/v1/company/locations/{oak}")).json()
    assert [loc["name"] for loc in after["locations"]] == ["Sacramento Hub"]


async def test_customer_emails_use_the_company_identity(client: AsyncClient):
    await client.put("/v1/company", json={"sender_name": "A Dispatch", "reply_to": "ops@a.example"})
    cust = (
        await client.post(
            "/v1/customers",
            json={
                "name": "Harbor",
                "contacts": [{"name": "L B", "email": "lb@h.example", "is_primary": True}],
            },
        )
    ).json()
    await client.post(f"/v1/customers/{cust['id']}/email", json={"body": "Hi"})
    mail = get_dev_mailbox().messages[0]
    assert mail.from_name == "A Dispatch" and mail.reply_to == "ops@a.example"
    assert mail.subject == "Update from A Dispatch"


async def test_audit_log_attributes_people_and_agents(client: AsyncClient, customer_id: str):
    start = datetime.now(UTC) + timedelta(hours=2)
    body = shipment_payload(customer_id)
    body["pickup"]["window_start"] = start.isoformat()
    body["pickup"]["window_end"] = (start + timedelta(hours=1)).isoformat()
    await client.post("/v1/shipments", json=body)
    await client.post("/v1/drivers", json={"name": "Ana Local", "skip_onboarding": True})
    await client.post("/v1/agents/run", params={"agent": "dispatch"})

    log = (await client.get("/v1/audit", params={"days": 1})).json()
    actions = {(i["actor_kind"], i["actor_name"], i["action"]) for i in log["items"]}
    assert ("person", "Test Owner", "Added a customer") in actions
    assert ("person", "Test Owner", "Created a shipment") in actions
    assert ("agent", "Dispatch agent", "Requested approval") in actions
    assert any(
        i["category"] == "security" and i["action"] == "Created the workspace" for i in log["items"]
    )
    assert log["today_by_agents"] >= 1 and log["today_by_people"] >= 3

    agents_only = (await client.get("/v1/audit", params={"actor": "agent"})).json()
    assert agents_only["items"] and all(i["actor_kind"] == "agent" for i in agents_only["items"])
    fleet = (await client.get("/v1/audit", params={"category": "fleet"})).json()
    assert [i["action"] for i in fleet["items"]] == ["Added a driver"]
    page = (await client.get("/v1/audit", params={"limit": 2, "offset": 1})).json()
    assert len(page["items"]) == 2 and page["total"] == log["total"]

    csv = await client.get("/v1/audit/export")
    assert csv.status_code == 200 and csv.text.startswith("time_utc,actor_type,actor")
    assert "Dispatch agent" in csv.text


async def test_notification_preferences_and_delivery(client: AsyncClient, customer_id: str):
    prefs = (await client.get("/v1/notifications/preferences")).json()
    assert prefs["channels"]["critical_exceptions"]["email"] is True  # owner default
    assert prefs["channels"]["ai_approvals"]["in_app"] is True
    assert set(prefs["live_channels"]) == {"in_app", "email"}

    resp = await client.put(
        "/v1/notifications/preferences",
        json={
            "channels": {
                "critical_exceptions": {"email": True},
                "ai_approvals": {"email": False, "in_app": False},
            },
            "quiet_hours": False,
        },
    )
    out = resp.json()
    assert out["channels"]["ai_approvals"]["email"] is False
    assert out["channels"]["ai_approvals"]["in_app"] is True  # can't be turned off

    assert (await client.post("/v1/notifications/test")).status_code == 204
    assert get_dev_mailbox().messages[0].subject == "Test notification from Lanewise"

    # A failed delivery reaches people who asked for it; the worker sends it after relaying.
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    for st in ("assigned", "picked_up", "failed"):
        await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
    before = len(get_dev_mailbox().messages)
    await worker.relay_once()
    # The owner caused it, so the owner isn't emailed about their own action.
    assert len(get_dev_mailbox().messages) == before

    reset = (await client.post("/v1/notifications/preferences/reset")).json()
    assert reset["channels"]["ai_approvals"]["email"] is True


async def test_billing_usage_and_details(client: AsyncClient):
    await client.post("/v1/vehicles", json={"code": "V-1"})
    b = (await client.get("/v1/billing")).json()
    usage = {u["key"]: u["used"] for u in b["usage"]}
    assert usage["vehicles"] == 1 and usage["seats"] == 1 and b["plan"] == ""
    assert len(b["history"]) == 6
    d = await client.put(
        "/v1/billing/details",
        json={
            "billing_contact": "Olivia",
            "invoice_email": "billing@a.example",
            "purchase_order": "PO-1",
        },
    )
    assert d.status_code == 200
    assert (await client.get("/v1/billing")).json()["details"]["purchase_order"] == "PO-1"
    bad = await client.put("/v1/billing/details", json={"invoice_email": "nope"})
    assert bad.status_code == 422
