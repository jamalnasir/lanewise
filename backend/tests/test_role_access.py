"""Each role sees and changes only its own parts of the app (app/core/access.py), through the
API as well as the menus: Operations Manager all operations, Dispatcher shipments, dispatch,
the warehouse and the fleet (customers read only), Customer Success shipments, returns,
customers and conversations, Read only dashboards and records without changes."""

import pytest
from httpx import AsyncClient

from app.core import access
from tests.conftest import shipment_payload
from tests.test_auth import bearer, invite_and_accept


async def _as(client: AsyncClient, anon: AsyncClient, role: str) -> dict:
    tokens = await invite_and_accept(client, anon, f"{role}@example.com", role)
    return bearer(tokens)


@pytest.mark.parametrize(
    ("role", "allowed", "refused"),
    [
        (
            "dispatcher",
            [
                "/v1/shipments",
                "/v1/dispatch/timeline",
                "/v1/drivers",
                "/v1/products",
                "/v1/customers",
            ],
            ["/v1/audit", "/v1/api-keys", "/v1/carrier-accounts"],
        ),
        (
            "customer_success",
            ["/v1/shipments", "/v1/customers", "/v1/returns", "/v1/inbox/conversations"],
            ["/v1/drivers", "/v1/vehicles", "/v1/products", "/v1/orders", "/v1/route-plans"],
        ),
        (
            "viewer",
            ["/v1/shipments", "/v1/exceptions", "/v1/documents", "/v1/dashboard/overview"],
            [
                "/v1/customers",
                "/v1/drivers",
                "/v1/orders",
                "/v1/returns",
                "/v1/inbox/conversations",
            ],
        ),
        (
            "operations_manager",
            ["/v1/shipments", "/v1/drivers", "/v1/customers", "/v1/shipping-rules", "/v1/agents"],
            ["/v1/audit", "/v1/api-keys", "/v1/webhooks", "/v1/billing/wallet"],
        ),
    ],
)
async def test_each_role_reaches_only_its_areas(
    client: AsyncClient, anon: AsyncClient, role: str, allowed: list[str], refused: list[str]
):
    who = await _as(client, anon, role)
    me = (await anon.get("/v1/auth/me", headers=who)).json()
    assert me["access"] == access.areas_for(role)
    for path in allowed:
        r = await anon.get(path, headers=who)
        assert r.status_code != 403, (role, path, r.text)
    for path in refused:
        r = await anon.get(path, headers=who)
        assert r.status_code == 403, (role, path, r.status_code)


async def test_view_only_areas_refuse_changes(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    dispatcher = await _as(client, anon, "dispatcher")
    seen = await anon.get(f"/v1/customers/{customer_id}", headers=dispatcher)
    assert seen.status_code == 200
    edit = await anon.patch(f"/v1/customers/{customer_id}", json={"notes": "x"}, headers=dispatcher)
    assert edit.status_code == 403
    assert edit.json()["error"]["message"] == "Your role (Dispatcher) can't change customers"

    cs = await _as(client, anon, "customer_success")
    s = await client.post("/v1/shipments", json=shipment_payload(customer_id))
    sid = s.json()["id"]
    page = await anon.get(f"/v1/shipments/{sid}/returns", headers=cs)
    assert page.status_code == 200  # a shipment's returns show on its page
    assign = await anon.put(f"/v1/shipments/{sid}/assignment", json={"driver_id": None}, headers=cs)
    assert assign.status_code == 403 and "dispatch" in assign.text

    viewer = await _as(client, anon, "viewer")
    assert (await anon.get(f"/v1/shipments/{sid}/returns", headers=viewer)).status_code == 200
    made = await anon.post(
        f"/v1/shipments/{sid}/returns", json={"reason": "damaged"}, headers=viewer
    )
    assert made.status_code == 403


async def test_owner_and_admin_reach_everything(client: AsyncClient, anon: AsyncClient):
    admin = await _as(client, anon, "admin")
    me = (await anon.get("/v1/auth/me", headers=admin)).json()
    assert set(me["access"]) == set(access.AREAS) and set(me["access"].values()) == {"edit"}
    for path in ("/v1/audit", "/v1/api-keys", "/v1/drivers", "/v1/orders", "/v1/customers"):
        assert (await anon.get(path, headers=admin)).status_code == 200, path


async def test_api_keys_keep_their_own_access(client: AsyncClient, anon: AsyncClient):
    """Keys aren't people: a read key still reads every area (it acts as Read only otherwise)."""
    key = await client.post("/v1/api-keys", json={"name": "reports", "access": "read"})
    assert key.status_code == 201, key.text
    auth = {"Authorization": f"Bearer {key.json()['secret']}"}
    for path in ("/v1/drivers", "/v1/customers", "/v1/orders"):
        assert (await anon.get(path, headers=auth)).status_code == 200, path
    assert (await anon.post("/v1/drivers", json={"name": "x"}, headers=auth)).status_code == 403
