"""API keys: created by admins, shown once, scoped to a role, revoked at once."""

from httpx import AsyncClient

from tests.conftest import shipment_payload


async def test_read_key_reads_and_cannot_write(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    made = await client.post("/v1/api-keys", json={"name": "Warehouse system", "access": "read"})
    assert made.status_code == 201, made.text
    key = made.json()
    assert key["secret"].startswith("lw_live_") and key["prefix"] == key["secret"][:16]
    listed = (await client.get("/v1/api-keys")).json()
    assert [k["name"] for k in listed] == ["Warehouse system"]
    assert "secret" not in listed[0] and listed[0]["access"] == "read"

    anon.headers["Authorization"] = f"Bearer {key['secret']}"
    assert (await anon.get("/v1/shipments")).status_code == 200
    write = await anon.post("/v1/shipments", json=shipment_payload(customer_id))
    assert write.status_code == 403
    # A key can't manage keys (admin only).
    assert (await anon.get("/v1/api-keys")).status_code == 403
    used = (await client.get("/v1/api-keys")).json()[0]
    assert used["last_used_at"] is not None

    assert (await client.delete(f"/v1/api-keys/{key['id']}")).status_code == 204
    assert (await anon.get("/v1/shipments")).status_code == 401
    assert (await client.get("/v1/api-keys")).json() == []


async def test_write_key_creates_shipments(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    key = (await client.post("/v1/api-keys", json={"name": "ERP", "access": "write"})).json()
    anon.headers["Authorization"] = f"Bearer {key['secret']}"
    made = await anon.post("/v1/shipments", json=shipment_payload(customer_id))
    assert made.status_code == 201, made.text
    audit = (await client.get("/v1/audit")).json()["items"]
    assert any(i["actor_kind"] == "api_key" and i["actor_name"] == "ERP" for i in audit)


async def test_keys_are_per_company_and_unknown_keys_fail(
    client: AsyncClient, other_client: AsyncClient, anon: AsyncClient
):
    key = (await client.post("/v1/api-keys", json={"name": "A only"})).json()
    assert (await other_client.get("/v1/api-keys")).json() == []
    assert (await other_client.delete(f"/v1/api-keys/{key['id']}")).status_code == 404
    anon.headers["Authorization"] = "Bearer lw_not-a-real-key"
    assert (await anon.get("/v1/shipments")).status_code == 401
