"""Customers: profile, contacts, locations, contracts, list, import/export, reports."""

import base64
import uuid
from datetime import UTC, date, datetime, timedelta

from httpx import AsyncClient
from sqlalchemy import update

from app.core.db import open_tenant_session, tenant_db_name, utcnow
from app.core.email import get_dev_mailbox
from app.modules.crm.reports import send_weekly_reports
from app.modules.shipments.models import Shipment, ShipmentStatus
from tests.conftest import shipment_payload


async def _tenant(client: AsyncClient) -> uuid.UUID:
    return uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])


async def _new(client: AsyncClient, name: str, **extra) -> dict:
    resp = await client.post("/v1/customers", json={"name": name, **extra})
    assert resp.status_code == 201, resp.text
    return resp.json()


async def _deliver(client: AsyncClient, customer_id: str, when: datetime, delay: int) -> str:
    created = await client.post("/v1/shipments", json=shipment_payload(customer_id))
    assert created.status_code == 201, created.text
    sid = uuid.UUID(created.json()["id"])
    async with open_tenant_session(tenant_db_name(await _tenant(client))) as session:
        await session.execute(
            update(Shipment)
            .where(Shipment.id == sid)
            .values(
                status=ShipmentStatus.DELIVERED,
                delivery_window_start=when,
                delivery_window_end=when + timedelta(hours=2),
                delay_minutes=delay,
            )
        )
        await session.commit()
    return created.json()["number"]


async def test_patch_profile_and_owner(client: AsyncClient, customer_id: str):
    me = (await client.get("/v1/auth/me")).json()
    resp = await client.patch(
        f"/v1/customers/{customer_id}",
        json={
            "legal_name": "Test Retail, LLC",
            "website": "testretail.example",
            "industry": "Retail",
            "credit_limit": "25000",
            "notes": "Dock 4 only",
            "weekly_report": True,
            "account_owner_id": me["user"]["id"],
        },
    )
    assert resp.status_code == 200, resp.text
    c = resp.json()
    assert c["legal_name"] == "Test Retail, LLC" and c["weekly_report"] is True
    assert float(c["credit_limit"]) == 25000 and c["account_owner"] == "Test Owner"
    assert c["name"] == "Test Retail"  # untouched

    bad = await client.patch(
        f"/v1/customers/{customer_id}", json={"account_owner_id": str(uuid.uuid4())}
    )
    assert bad.status_code == 400
    cleared = await client.patch(f"/v1/customers/{customer_id}", json={"account_owner_id": None})
    assert cleared.json()["account_owner"] == "" and cleared.json()["account_owner_id"] is None


async def test_contacts_keep_exactly_one_primary(client: AsyncClient, customer_id: str):
    base = f"/v1/customers/{customer_id}/contacts"
    c = (await client.post(base, json={"name": "Bill Payer", "role": "billing"})).json()
    assert [x["name"] for x in c["contacts"] if x["is_primary"]] == ["Jo Tester"]
    bill = next(x for x in c["contacts"] if x["name"] == "Bill Payer")
    assert bill["role"] == "billing"

    c = (await client.post(base, json={"name": "New Lead", "is_primary": True})).json()
    primaries = [x for x in c["contacts"] if x["is_primary"]]
    assert [x["name"] for x in primaries] == ["New Lead"] and primaries[0]["role"] == "primary"
    jo = next(x for x in c["contacts"] if x["name"] == "Jo Tester")
    assert jo["role"] == "other"

    c = (await client.patch(f"{base}/{jo['id']}", json={"role": "primary"})).json()
    assert [x["name"] for x in c["contacts"] if x["is_primary"]] == ["Jo Tester"]

    # Removing the primary promotes another contact.
    c = (await client.delete(f"{base}/{jo['id']}")).json()
    assert sum(x["is_primary"] for x in c["contacts"]) == 1
    # Demoting the only remaining primary hands it to another contact.
    lead = next(x for x in c["contacts"] if x["is_primary"])
    c = (await client.patch(f"{base}/{lead['id']}", json={"is_primary": False})).json()
    assert sum(x["is_primary"] for x in c["contacts"]) == 1
    assert next(x for x in c["contacts"] if x["id"] == lead["id"])["is_primary"] is False
    for x in c["contacts"]:
        c = (await client.delete(f"{base}/{x['id']}")).json()
    assert c["contacts"] == []


async def test_locations_and_contracts(client: AsyncClient, customer_id: str):
    base = f"/v1/customers/{customer_id}"
    loc = {"name": "Oakland DC", "line1": "1 Main St", "city": "Oakland", "region": "CA"}
    c = (await client.post(f"{base}/locations", json=loc)).json()
    c = (
        await client.post(
            f"{base}/locations",
            json={**loc, "name": "San Jose", "city": "San Jose", "receiving_hours": "Mon–Fri"},
        )
    ).json()
    assert c["locations_summary"] == "2 locations · Oakland, San Jose"
    first = c["locations"][0]["id"]
    c = (
        await client.put(f"{base}/locations/{first}", json={**loc, "dock_notes": "Dock 3"})
    ).json()
    assert c["locations"][0]["dock_notes"] == "Dock 3"
    c = (await client.delete(f"{base}/locations/{first}")).json()
    assert c["locations_summary"] == "1 location · San Jose"

    soon = (utcnow().date() + timedelta(days=20)).isoformat()
    later = (utcnow().date() + timedelta(days=200)).isoformat()
    c = (await client.post(f"{base}/contracts", json={"name": "MSA", "renews_on": soon})).json()
    c = (await client.post(f"{base}/contracts", json={"name": "Rates", "renews_on": later})).json()
    by_name = {k["name"]: k for k in c["contracts"]}
    assert by_name["MSA"]["renews_in_days"] == 20 and by_name["Rates"]["renews_in_days"] is None
    msa = by_name["MSA"]["id"]
    c = (await client.put(f"{base}/contracts/{msa}", json={"name": "MSA 2027"})).json()
    assert {k["name"] for k in c["contracts"]} == {"MSA 2027", "Rates"}
    missing_doc = await client.post(
        f"{base}/contracts", json={"name": "X", "document_id": str(uuid.uuid4())}
    )
    assert missing_doc.status_code == 404
    c = (await client.delete(f"{base}/contracts/{msa}")).json()
    assert [k["name"] for k in c["contracts"]] == ["Rates"]


async def test_list_search_filter_sort(client: AsyncClient):
    await _new(client, "Alpha Foods", status="active", contacts=[{"name": "Zed Quill"}])
    await _new(client, "Beta Goods", status="at_risk", legal_name="Gamma Holdings")
    hot = await _new(client, "Cedar Co", status="active")
    await _deliver(client, hot["id"], utcnow() - timedelta(days=1), 0)

    page = (await client.get("/v1/customers")).json()
    assert [c["name"] for c in page["items"]] == ["Alpha Foods", "Beta Goods", "Cedar Co"]
    assert page["counts"]["all"] == 3 and page["counts"]["active"] == 2
    assert page["items"][0]["last_interaction"] is None

    assert [c["name"] for c in (await client.get("/v1/customers?q=quill")).json()["items"]] == [
        "Alpha Foods"
    ]
    assert [c["name"] for c in (await client.get("/v1/customers?q=gamma")).json()["items"]] == [
        "Beta Goods"
    ]
    risk = (await client.get("/v1/customers?status=at_risk")).json()
    assert [c["name"] for c in risk["items"]] == ["Beta Goods"] and risk["counts"]["all"] == 3
    desc = (await client.get("/v1/customers?sort=name&order=desc")).json()["items"]
    assert desc[0]["name"] == "Cedar Co"
    ontime = (await client.get("/v1/customers?sort=on_time&order=desc")).json()["items"]
    assert ontime[0]["name"] == "Cedar Co"
    paged = (await client.get("/v1/customers?limit=1&offset=1")).json()
    assert [c["name"] for c in paged["items"]] == ["Beta Goods"] and paged["total"] == 3


def _csv(text: str) -> str:
    return base64.b64encode(text.encode()).decode()


async def test_import_preview_and_merge(client: AsyncClient):
    await _new(client, "Harbor Goods", website="harbor.example")
    data = _csv(
        "Company Name,Website,Contact,Email,Credit Limit,Billing Email,Junk\n"
        "harbor goods,ignored.example,Laura B,laura@harbor.example,5000,ap@harbor.example,x\n"
        "Fresh Co,fresh.example,Sam,sam@fresh.example,\"$12,000\",,y\n"
        ",nobody.example,,,,,z\n"
        "Bad Credit,,,,lots,,\n"
    )
    pre = await client.post("/v1/customers/import/preview", json={"data_base64": data})
    assert pre.status_code == 200, pre.text
    p = pre.json()
    mapping = {c["column"]: c["target"] for c in p["columns"]}
    assert mapping["Company Name"] == "name" and mapping["Email"] == "primary_contact_email"
    assert mapping["Billing Email"] == "billing_contact_email" and mapping["Junk"] == "skip"
    assert next(c for c in p["columns"] if c["column"] == "Website")["match"] == 100
    assert (p["rows"], p["new"], p["existing"], p["needs_fix"]) == (4, 1, 1, 2)
    # Recounted with the person's mapping: without the credit limit, "Bad Credit" is fine.
    remap = await client.post(
        "/v1/customers/import/preview",
        json={"data_base64": data, "mapping": {**mapping, "Credit Limit": "skip"}},
    )
    assert (remap.json()["new"], remap.json()["needs_fix"]) == (2, 1)

    resp = await client.post(
        "/v1/customers/import", json={"data_base64": data, "mapping": mapping}
    )
    assert resp.status_code == 200, resp.text
    out = resp.json()
    assert out["created"] == 1 and out["merged"] == 1
    assert sorted(s["row"] for s in out["skipped"]) == [3, 4]

    items = (await client.get("/v1/customers")).json()["items"]
    assert sorted(c["name"] for c in items) == ["Fresh Co", "Harbor Goods"]  # no duplicate
    harbor = next(c for c in items if c["name"] == "Harbor Goods")
    assert harbor["website"] == "harbor.example"  # filled fields are kept
    assert float(harbor["credit_limit"]) == 5000
    roles = {x["email"]: (x["role"], x["is_primary"]) for x in harbor["contacts"]}
    assert roles == {
        "laura@harbor.example": ("primary", True),
        "ap@harbor.example": ("billing", False),
    }
    fresh = next(c for c in items if c["name"] == "Fresh Co")
    assert float(fresh["credit_limit"]) == 12000

    # Re-importing the same file merges again, never duplicates.
    again = await client.post(
        "/v1/customers/import", json={"data_base64": data, "mapping": mapping}
    )
    assert again.json()["created"] == 0 and again.json()["merged"] == 2
    no_name = await client.post(
        "/v1/customers/import", json={"data_base64": data, "mapping": {"Website": "website"}}
    )
    assert no_name.status_code == 400
    audit = (await client.get("/v1/audit?q=imported")).json()
    assert audit["total"] >= 1


async def test_export_csv(client: AsyncClient):
    await _new(
        client,
        "=Sneaky Co",
        contacts=[{"name": "Ann", "email": "ann@sneaky.example", "is_primary": True}],
    )
    resp = await client.get("/v1/customers/export.csv")
    assert resp.status_code == 200 and resp.headers["content-type"].startswith("text/csv")
    lines = resp.text.strip().splitlines()
    assert lines[0].startswith("name,legal_name,website")
    assert lines[1].startswith("'=Sneaky Co,") and "ann@sneaky.example" in lines[1]


async def test_on_time_series(client: AsyncClient, customer_id: str):
    now = utcnow()
    await _deliver(client, customer_id, now - timedelta(days=2), 0)
    await _deliver(client, customer_id, now - timedelta(days=2), 30)
    await _deliver(client, customer_id, now - timedelta(days=60), 0)

    month = (await client.get(f"/v1/customers/{customer_id}/on-time?days=30")).json()
    assert month["bucket"] == "day" and len(month["buckets"]) == 30
    assert (month["delivered"], month["on_time"]) == (2, 1)
    day = next(b for b in month["buckets"] if b["delivered"])
    assert day["start"] == (now - timedelta(days=2)).date().isoformat()

    quarter = (await client.get(f"/v1/customers/{customer_id}/on-time?days=90")).json()
    assert quarter["bucket"] == "week" and (quarter["delivered"], quarter["on_time"]) == (3, 2)
    assert all(date.fromisoformat(b["start"]).weekday() == 0 for b in quarter["buckets"])
    bad = await client.get(f"/v1/customers/{customer_id}/on-time?days=7")
    assert bad.status_code == 422


async def test_weekly_report_sends_once(client: AsyncClient):
    c = await _new(
        client,
        "Report Co",
        weekly_report=True,
        contacts=[{"name": "Ria", "email": "ria@report.example", "is_primary": True}],
    )
    await _new(
        client,
        "Quiet Co",
        contacts=[{"name": "Q", "email": "q@quiet.example", "is_primary": True}],
    )
    monday = datetime(2026, 11, 30, 17, 0, tzinfo=UTC)  # 9:00 in California, 17:00 UTC
    on_time = await _deliver(client, c["id"], monday - timedelta(days=2), 0)
    late = await _deliver(client, c["id"], monday - timedelta(days=3), 45)
    await _deliver(client, c["id"], monday - timedelta(days=20), 45)  # outside the week
    assert on_time != late
    tenant = await _tenant(client)
    mailbox = get_dev_mailbox().messages
    mailbox.clear()
    async with open_tenant_session(tenant_db_name(tenant)) as session:
        sunday = monday - timedelta(days=1)
        assert await send_weekly_reports(session, tenant, "Company A", sunday) == 0
        assert await send_weekly_reports(session, tenant, "Company A", monday) == 1
        later = monday + timedelta(hours=3)
        assert await send_weekly_reports(session, tenant, "Company A", later) == 0
    assert len(mailbox) == 1
    mail = mailbox[0]
    assert mail.to == "ria@report.example" and "weekly on-time report" in mail.subject
    assert "Delivered: 2" in mail.text and "1 of 2 (50%)" in mail.text
    assert late in mail.text and on_time not in mail.text

    test = await client.post(f"/v1/customers/{c['id']}/weekly-report/test")
    assert test.status_code == 200, test.text
    assert test.json()["to"] == "ria@report.example" and len(mailbox) == 2


async def test_documents_filter_by_customer(client: AsyncClient, customer_id: str):
    other = await _new(client, "Other Co")
    mine = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    theirs = (await client.post("/v1/shipments", json=shipment_payload(other["id"]))).json()
    pdf = base64.b64encode(b"%PDF-1.4 test").decode()
    for sid in (mine["id"], theirs["id"]):
        r = await client.post(
            "/v1/documents",
            json={
                "kind": "proof_of_delivery",
                "filename": "pod.pdf",
                "content_type": "application/pdf",
                "data_base64": pdf,
                "shipment_id": sid,
            },
        )
        assert r.status_code == 201, r.text
    docs = (await client.get(f"/v1/documents?customer_id={customer_id}")).json()["items"]
    assert [d["shipment_id"] for d in docs] == [mine["id"]]


async def test_shipment_counts_follow_the_customer_filter(client: AsyncClient, customer_id: str):
    other = await _new(client, "Counts Other Co")
    await client.post("/v1/shipments", json=shipment_payload(customer_id))
    for _ in range(2):
        await client.post("/v1/shipments", json=shipment_payload(other["id"]))
    mine = (await client.get("/v1/shipments", params={"customer_id": customer_id})).json()
    assert mine["counts"]["all"] == 1 == mine["total"]
    everyone = (await client.get("/v1/shipments")).json()
    assert everyone["counts"]["all"] == 3


async def test_account_brief_from_the_account_data(client: AsyncClient, customer_id: str):
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    brief = await client.get(f"/v1/customers/{customer_id}/brief")
    assert brief.status_code == 200, brief.text
    b = brief.json()
    assert b["active_shipments"] == 1 and b["delivered_30d"] == 0
    assert b["on_time_30d"] is None and b["volume_change"] is None  # no history yet
    assert b["headline"].endswith("has 1 active shipment.") or "1 active shipment" in b["headline"]
    assert b["top_lane"] == f"{s['origin_city']} → {s['destination_city']}"
    assert b["top_lane_loads"] == 1
    missing = await client.get("/v1/customers/00000000-0000-4000-8000-000000000000/brief")
    assert missing.status_code == 404
