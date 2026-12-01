"""Driver profile fields, onboarding checks and the roster export."""

import csv
import io

from httpx import AsyncClient

from tests.conftest import shipment_payload


async def test_profile_fields_round_trip(client: AsyncClient):
    body = {
        "name": "Kyle Dawson",
        "cdl_number": "D1234567",
        "cdl_state": "CA",
        "endorsements": ["tanker", "doubles_triples"],
        "driver_type": "owner_operator",
        "pay_rate": "$0.58 per mile",
        "hos_rule": "ca_80_8",
        "team": "team",
        "preferred_contact": "email",
        "years_driving": 9,
        "skip_onboarding": True,
    }
    d = (await client.post("/v1/drivers", json=body)).json()
    assert d["status"] == "available" and not d["onboarding"]
    assert d["endorsements"] == ["tanker", "doubles_triples"] and d["hos_rule"] == "ca_80_8"
    patched = await client.patch(
        f"/v1/drivers/{d['id']}", json={"endorsements": [], "languages": "English, Spanish"}
    )
    p = patched.json()
    assert p["endorsements"] == [] and p["languages"] == "English, Spanish"
    bad = await client.post("/v1/drivers", json={"name": "X", "endorsements": ["pilot"]})
    assert bad.status_code == 422


async def test_onboarding_keeps_driver_off_dispatch(client: AsyncClient, customer_id: str):
    d = (await client.post("/v1/drivers", json={"name": "Jordan Ellis"})).json()
    assert d["onboarding"] and d["status"] == "onboarding"
    assert [c["key"] for c in d["checks"]] == [
        "cdl_verified", "medical_card", "mvr", "drug_test", "clearinghouse",
    ]  # fmt: skip
    assert (await client.get("/v1/drivers")).json()["counts"]["onboarding"] == 1

    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    refused = await client.put(f"/v1/shipments/{s['id']}/assignment", json={"driver_id": d["id"]})
    assert refused.status_code in (400, 409, 422) and "onboarding" in refused.text

    # Hazmat adds the TSA check.
    hz = (await client.patch(f"/v1/drivers/{d['id']}", json={"endorsements": ["hazmat"]})).json()
    assert hz["checks"][-1]["key"] == "tsa"

    att = await client.put(
        f"/v1/drivers/{d['id']}/checks/tsa", json={"status": "attention", "note": "No letter"}
    )
    assert att.json()["checks"][-1]["note"] == "No letter" and att.json()["onboarding"]
    assert (
        await client.put(f"/v1/drivers/{d['id']}/checks/nope", json={"status": "done"})
    ).status_code in (400, 422)

    for key in ("cdl_verified", "medical_card", "mvr", "drug_test", "clearinghouse", "tsa"):
        last = (
            await client.put(f"/v1/drivers/{d['id']}/checks/{key}", json={"status": "done"})
        ).json()
    assert not last["onboarding"] and last["status"] == "available"
    ok = await client.put(f"/v1/shipments/{s['id']}/assignment", json={"driver_id": d["id"]})
    assert ok.status_code == 200, ok.text


async def test_export_csv(client: AsyncClient):
    await client.post("/v1/drivers", json={"name": "Ana Ruiz", "skip_onboarding": True})
    await client.post("/v1/drivers", json={"name": "Ben Cho"})
    resp = await client.get("/v1/drivers/export.csv")
    assert resp.status_code == 200 and resp.headers["content-type"].startswith("text/csv")
    rows = list(csv.reader(io.StringIO(resp.text)))
    assert rows[0][:3] == ["Code", "Name", "Status"]
    assert {r[1]: r[2] for r in rows[1:]} == {"Ana Ruiz": "available", "Ben Cho": "onboarding"}
    only = await client.get("/v1/drivers/export.csv", params={"status": "onboarding"})
    assert len(list(csv.reader(io.StringIO(only.text)))) == 2
