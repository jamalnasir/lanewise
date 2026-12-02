"""Communication: threads, sending, notes, templates, counts, AI drafts."""

from httpx import AsyncClient

from app.core.email import get_dev_mailbox
from tests.conftest import shipment_payload


async def _customer(client: AsyncClient) -> dict:
    resp = await client.post(
        "/v1/customers",
        json={
            "name": "Harbor Goods",
            "contact_preference": "Email",
            "contacts": [
                {
                    "name": "Laura Bennett",
                    "title": "VP Supply Chain",
                    "email": "laura@harbor.example",
                    "phone": "(510) 555-0101",
                    "is_primary": True,
                }
            ],
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


async def _shipment(client: AsyncClient, customer_id: str, *transitions: str) -> dict:
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    for st in transitions:
        r = await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
        assert r.status_code == 200, r.text
    return (await client.get(f"/v1/shipments/{s['id']}")).json()


async def test_new_message_and_reply_send_email(client: AsyncClient):
    c = await _customer(client)
    contact = c["contacts"][0]
    s = await _shipment(client, c["id"])
    resp = await client.post(
        "/v1/inbox/conversations",
        json={
            "kind": "customer",
            "contact_id": contact["id"],
            "shipment_id": s["id"],
            "channel": "email",
            "subject": "Your delivery",
            "body": "Hi Laura, it's booked.",
        },
    )
    assert resp.status_code == 201, resp.text
    d = resp.json()
    conv = d["conversation"]
    assert conv["name"] == "Laura Bennett" and conv["company"] == "Harbor Goods"
    assert conv["role"] == "VP Supply Chain" and conv["shipment_number"] == s["number"]
    assert d["customer"]["open_threads"] == 1 and d["contact"]["phone"] == "(510) 555-0101"
    assert d["shipment"]["number"] == s["number"]
    assert [m["author_name"] for m in d["messages"]] == ["Test Owner"]
    mail = get_dev_mailbox().messages[0]
    assert mail.to == "laura@harbor.example" and mail.subject == "Your delivery"
    assert mail.text == "Hi Laura, it's booked." and mail.from_name == "Company A"

    resp = await client.post(
        f"/v1/inbox/conversations/{conv['id']}/reply", json={"body": "One more thing."}
    )
    assert resp.status_code == 200, resp.text
    assert len(resp.json()["messages"]) == 2
    mail = get_dev_mailbox().messages[0]
    assert mail.subject == "Re: Your delivery" and mail.text == "One more thing."

    # A note is kept on the thread and sends nothing.
    sent = len(get_dev_mailbox().messages)
    resp = await client.post(
        f"/v1/inbox/conversations/{conv['id']}/notes", json={"body": "Call her after 2."}
    )
    assert resp.json()["messages"][-1]["direction"] == "note"
    assert resp.json()["conversation"]["last_preview"] == "Note: Call her after 2."
    assert len(get_dev_mailbox().messages) == sent


async def test_sms_is_refused_and_internal_sends_nothing(client: AsyncClient):
    c = await _customer(client)
    resp = await client.post(
        "/v1/inbox/conversations",
        json={
            "kind": "customer",
            "contact_id": c["contacts"][0]["id"],
            "channel": "sms",
            "body": "Hi",
        },
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "sms_not_connected"
    assert "SMS isn't connected yet" in resp.json()["error"]["message"]

    resp = await client.post(
        "/v1/inbox/conversations",
        json={"kind": "internal", "subject": "Dock 4", "body": "Dock 4 is closed."},
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["conversation"]["channel"] == "note"
    assert len(get_dev_mailbox().messages) == 0


async def test_templates_render_real_data(client: AsyncClient):
    c = await _customer(client)
    s = await _shipment(client, c["id"], "assigned", "picked_up", "in_transit")
    tpl = (
        await client.post(
            "/v1/inbox/templates",
            json={
                "name": "ETA update",
                "channel": "email",
                "subject": "{shipment} update",
                "body": "Hi {first name}, {shipment} is due at {eta}, window {window}. {link}",
                "auto_send": True,
            },
        )
    ).json()
    assert tpl["use_count"] == 0 and tpl["auto_send"] is True
    dup = await client.post(
        "/v1/inbox/templates", json={"name": "eta update", "body": "x", "channel": "email"}
    )
    assert dup.status_code == 400

    r = (
        await client.post(
            "/v1/inbox/templates/render",
            json={"template_id": tpl["id"], "shipment_id": s["id"]},
        )
    ).json()
    assert r["subject"] == f"{s['number']} update"
    assert r["body"].startswith(f"Hi Laura, {s['number']} is due at ")
    assert "{eta}" not in r["body"] and "{window}" not in r["body"]
    # The test carrier has no public tracking page: {link} is our own public ETA page.
    assert r["body"].endswith(s["share_url"]) and r["missing"] == []

    # Sending with the template counts a use.
    conv = (
        await client.post(
            "/v1/inbox/conversations",
            json={
                "kind": "customer",
                "contact_id": c["contacts"][0]["id"],
                "shipment_id": s["id"],
                "subject": r["subject"],
                "body": r["body"],
                "template_id": tpl["id"],
            },
        )
    ).json()["conversation"]
    templates = (await client.get("/v1/inbox/templates")).json()
    assert templates[0]["use_count"] == 1

    r = (
        await client.post(
            "/v1/inbox/templates/render",
            json={"body": "{driver} for {first name}", "conversation_id": conv["id"]},
        )
    ).json()
    assert r["body"] == "{driver} for Laura" and r["missing"] == ["driver"]

    resp = await client.delete(f"/v1/inbox/templates/{tpl['id']}")
    assert resp.status_code == 204
    assert (await client.get("/v1/inbox/templates")).json() == []


async def test_read_archive_and_counts(client: AsyncClient):
    c = await _customer(client)
    driver = (
        await client.post("/v1/drivers", json={"name": "Ana Diaz", "email": "ana@fleet.example"})
    ).json()
    first = (
        await client.post(
            "/v1/inbox/conversations",
            json={"kind": "customer", "contact_id": c["contacts"][0]["id"], "body": "Hello"},
        )
    ).json()["conversation"]
    await client.post(
        "/v1/inbox/conversations",
        json={"kind": "driver", "driver_id": driver["id"], "body": "Call me"},
    )
    assert get_dev_mailbox().messages[0].to == "ana@fleet.example"

    page = (await client.get("/v1/inbox/conversations")).json()
    assert page["total"] == 2
    assert page["counts"] == {
        "customers": 1,
        "drivers": 1,
        "internal": 0,
        "ai_drafts": 0,
        "unread": 0,
    }
    resp = await client.patch(f"/v1/inbox/conversations/{first['id']}", json={"unread": True})
    assert resp.json()["unread"] is True
    assert (await client.get("/v1/inbox/counts")).json()["unread"] == 1
    d = await client.get(f"/v1/inbox/conversations/{first['id']}", params={"mark_read": True})
    assert d.json()["conversation"]["unread"] is False

    await client.patch(f"/v1/inbox/conversations/{first['id']}", json={"status": "archived"})
    page = (await client.get("/v1/inbox/conversations", params={"kind": "customer"})).json()
    assert page["items"] == [] and page["counts"]["customers"] == 0
    page = (await client.get("/v1/inbox/conversations", params={"status": "archived"})).json()
    assert [x["id"] for x in page["items"]] == [first["id"]]

    found = (await client.get("/v1/inbox/conversations", params={"q": "ana"})).json()
    assert [x["name"] for x in found["items"]] == ["Ana Diaz"]
    found = (
        await client.get("/v1/inbox/conversations", params={"q": "harbor", "status": "all"})
    ).json()
    assert [x["name"] for x in found["items"]] == ["Laura Bennett"]

    audit = (await client.get("/v1/audit", params={"q": "conversation.archived"})).json()
    assert [e["action"] for e in audit["items"]] == ["Archived a conversation"]


async def test_draft_in_rules_mode_uses_real_eta(client: AsyncClient):
    c = await _customer(client)
    s = await _shipment(client, c["id"], "assigned", "picked_up", "in_transit")
    conv = (
        await client.post(
            "/v1/inbox/conversations",
            json={
                "kind": "customer",
                "contact_id": c["contacts"][0]["id"],
                "shipment_id": s["id"],
                "body": "Hello",
            },
        )
    ).json()["conversation"]
    sent = len(get_dev_mailbox().messages)
    for tone in ("professional", "concise", "reassuring"):
        resp = await client.post(f"/v1/inbox/conversations/{conv['id']}/draft", json={"tone": tone})
        assert resp.status_code == 200, resp.text
        d = resp.json()
        assert d["engine"] == "rules"
        assert d["text"].startswith("Hi Laura,") and s["number"] in d["text"]
        assert "expected at" in d["text"]
    assert len(get_dev_mailbox().messages) == sent  # a draft is never sent

    resp = await client.post(
        "/v1/inbox/draft",
        json={"tone": "concise", "contact_id": c["contacts"][0]["id"], "shipment_id": s["id"]},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["text"].startswith(f"Hi Laura, {s['number']} is on its way")


async def test_agent_and_crm_emails_are_logged_in_threads(client: AsyncClient):
    c = await _customer(client)
    s = await _shipment(client, c["id"], "assigned", "picked_up", "failed")
    await client.post("/v1/agents/run", params={"agent": "customer"})
    drafts = (await client.get("/v1/inbox/ai-drafts")).json()["items"]
    assert len(drafts) == 1
    assert drafts[0]["shipment_id"] == s["id"] and drafts[0]["contact_name"] == "Laura Bennett"
    assert (await client.get("/v1/inbox/counts")).json()["ai_drafts"] == 1

    ok = await client.post(
        f"/v1/agents/suggestions/{drafts[0]['id']}/approve", json={"body": "Hi Laura, sorry."}
    )
    assert ok.status_code == 200, ok.text
    page = (await client.get("/v1/inbox/conversations")).json()
    assert page["counts"]["ai_drafts"] == 0 and len(page["items"]) == 1
    d = (await client.get(f"/v1/inbox/conversations/{page['items'][0]['id']}")).json()
    assert d["shipment"]["id"] == s["id"]
    m = d["messages"][-1]
    assert m["author_kind"] == "agent" and m["author_name"] == "Customer agent"
    assert m["approved_by"] == "Test Owner" and m["body"] == "Hi Laura, sorry."

    # The CRM endpoint's email lands in the open thread with the same contact.
    resp = await client.post(f"/v1/customers/{c['id']}/email", json={"body": "Following up."})
    assert resp.status_code == 200, resp.text
    page = (await client.get("/v1/inbox/conversations")).json()
    assert len(page["items"]) == 1  # the open thread with the same contact
    d = (await client.get(f"/v1/inbox/conversations/{page['items'][0]['id']}")).json()
    assert d["messages"][-1]["body"] == "Following up."
    assert d["messages"][-1]["author_name"] == "Test Owner"


async def test_other_company_cannot_see_threads(client: AsyncClient, other_client: AsyncClient):
    c = await _customer(client)
    conv = (
        await client.post(
            "/v1/inbox/conversations",
            json={"kind": "customer", "contact_id": c["contacts"][0]["id"], "body": "Hi"},
        )
    ).json()["conversation"]
    assert (await other_client.get(f"/v1/inbox/conversations/{conv['id']}")).status_code == 404
    assert (await other_client.get("/v1/inbox/conversations")).json()["total"] == 0
