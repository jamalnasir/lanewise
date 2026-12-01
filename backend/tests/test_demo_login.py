"""One-click demo sign-in: local development only, seeded demo accounts only."""

from httpx import AsyncClient

from app.core.config import get_settings
from app.core.db import control_sessionmaker
from app.modules.identity.demo import DEMO_ACCOUNTS
from app.scripts.seed import ensure_demo_accounts, seed_control


async def seed_accounts() -> None:
    async with control_sessionmaker()() as control:
        await seed_control(control, "lw_demo_test")


async def test_demo_accounts_cover_every_role(anon: AsyncClient):
    await seed_accounts()
    resp = await anon.get("/v1/auth/demo-accounts")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["company"] == "Bayline Freight Co."
    roles = [a["role"] for a in body["accounts"]]
    assert roles == [
        "owner",
        "admin",
        "operations_manager",
        "dispatcher",
        "customer_success",
        "viewer",
    ]


async def test_demo_login_signs_in_without_password(anon: AsyncClient):
    await seed_accounts()
    resp = await anon.post("/v1/auth/demo-login", json={"email": "ops@bayline.example.com"})
    assert resp.status_code == 200, resp.text
    token = resp.json()["access_token"]
    me = await anon.get("/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.json()["role"] == "operations_manager"


async def test_only_demo_accounts(anon: AsyncClient, client: AsyncClient):
    await seed_accounts()
    resp = await anon.post("/v1/auth/demo-login", json={"email": "owner@a.example.com"})
    assert resp.status_code == 404  # a real account, but not a demo one


async def test_off_outside_local(anon: AsyncClient, monkeypatch):
    await seed_accounts()
    monkeypatch.setenv("DEMO_LOGIN_ENABLED", "false")
    get_settings.cache_clear()
    try:
        assert (await anon.get("/v1/auth/demo-accounts")).status_code == 404
        resp = await anon.post("/v1/auth/demo-login", json={"email": "demo@bayline.example.com"})
        assert resp.status_code == 404
    finally:
        get_settings.cache_clear()


async def test_ensure_accounts_adds_only_missing(anon: AsyncClient):
    await seed_accounts()
    async with control_sessionmaker()() as control:
        assert await ensure_demo_accounts(control) == 0
    assert len(DEMO_ACCOUNTS) == 6
