from httpx import AsyncClient

from tests.conftest import OTHER_TENANT, shipment_payload


async def test_health(client: AsyncClient):
    resp = await client.get("/health")
    assert resp.json() == {"status": "ok"}


async def test_tenant_header_required(client: AsyncClient):
    resp = await client.get("/v1/shipments", headers={"X-Tenant-ID": "not-a-uuid"})
    assert resp.status_code == 400


async def test_create_and_list_shipment(client: AsyncClient, customer_id: str):
    resp = await client.post("/v1/shipments", json=shipment_payload(customer_id))
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["number"] == "SL-40001"
    assert body["status"] == "booked"
    assert body["customer_name"] == "Test Retail"

    page = (await client.get("/v1/shipments")).json()
    assert page["total"] == 1
    assert page["counts"]["all"] == 1


async def test_driver_on_create_assigns(client: AsyncClient, customer_id: str):
    payload = shipment_payload(customer_id, driver_name="Pat Driver")
    resp = await client.post("/v1/shipments", json=payload)
    assert resp.json()["status"] == "assigned"


async def test_idempotency_key_replays_response(client: AsyncClient, customer_id: str):
    headers = {"Idempotency-Key": "book-123"}
    first = await client.post("/v1/shipments", json=shipment_payload(customer_id), headers=headers)
    second = await client.post("/v1/shipments", json=shipment_payload(customer_id), headers=headers)
    assert first.status_code == second.status_code == 201
    assert second.headers.get("Idempotent-Replayed") == "true"
    assert first.json()["id"] == second.json()["id"]
    assert (await client.get("/v1/shipments")).json()["total"] == 1


async def test_tenant_isolation(client: AsyncClient, customer_id: str):
    await client.post("/v1/shipments", json=shipment_payload(customer_id))
    other = await client.get("/v1/shipments", headers={"X-Tenant-ID": str(OTHER_TENANT)})
    assert other.json()["total"] == 0
    missing = await client.get(
        f"/v1/customers/{customer_id}", headers={"X-Tenant-ID": str(OTHER_TENANT)}
    )
    assert missing.status_code == 404


async def test_invalid_transition_rejected(client: AsyncClient, customer_id: str):
    sid = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()["id"]
    resp = await client.post(f"/v1/shipments/{sid}/transitions", json={"status": "delivered"})
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "invalid_transition"


async def test_lifecycle_and_customer_stats(client: AsyncClient, customer_id: str):
    sid = (
        await client.post(
            "/v1/shipments", json=shipment_payload(customer_id, driver_name="Pat Driver")
        )
    ).json()["id"]
    for status in ("picked_up", "in_transit", "delivered"):
        resp = await client.post(f"/v1/shipments/{sid}/transitions", json={"status": status})
        assert resp.status_code == 200, resp.text
    shipment = resp.json()
    assert [e["status"] for e in shipment["events"]][-1] == "delivered"

    customer = (await client.get(f"/v1/customers/{customer_id}")).json()
    assert customer["stats"]["completed_shipments"] == 1
    assert customer["stats"]["on_time_rate"] == 1.0


async def test_window_validation(client: AsyncClient, customer_id: str):
    payload = shipment_payload(customer_id)
    payload["delivery"]["window_end"] = payload["delivery"]["window_start"]
    resp = await client.post("/v1/shipments", json=payload)
    assert resp.status_code == 422
