"""Sign-in, sessions, password reset, invitations and roles."""

from datetime import UTC, datetime, timedelta

from httpx import AsyncClient
from sqlalchemy import update

from app.core.db import control_sessionmaker
from app.core.email import get_dev_mailbox
from app.modules.identity.models import AuthSession
from tests.conftest import PASSWORD, shipment_payload, signup


def bearer(tokens: dict) -> dict:
    return {"Authorization": f"Bearer {tokens['access_token']}"}


def last_link() -> str:
    return get_dev_mailbox().messages[0].link or ""


async def login(c: AsyncClient, email: str, password: str = PASSWORD, **extra):
    return await c.post("/v1/auth/login", json={"email": email, "password": password, **extra})


# ---------------------------------------------------------------- sign-up / sign-in


async def test_signup_creates_owner_workspace(anon: AsyncClient):
    tokens = await signup(anon, "Ada@Example.com", "Ada Freight", name="Ada Lovelace")
    me = (await anon.get("/v1/auth/me", headers=bearer(tokens))).json()
    assert me["user"]["email"] == "ada@example.com"  # stored lower-cased
    assert me["role"] == "owner"
    assert me["organization"]["name"] == "Ada Freight"
    assert [w["name"] for w in me["workspaces"]] == ["Ada Freight"]

    dup = await anon.post(
        "/v1/auth/signup",
        json={"name": "x", "email": "ada@example.com", "password": PASSWORD, "company_name": "y"},
    )
    assert dup.status_code == 409


async def test_signup_rejects_short_password(anon: AsyncClient):
    resp = await anon.post(
        "/v1/auth/signup",
        json={"name": "x", "email": "x@example.com", "password": "short", "company_name": "y"},
    )
    assert resp.status_code == 422


async def test_login_success_and_generic_failure(anon: AsyncClient):
    await signup(anon, "bo@example.com", "Bo Co")
    ok = await login(anon, "BO@example.com")
    assert ok.status_code == 200 and ok.json()["token_type"] == "bearer"

    wrong = await login(anon, "bo@example.com", "not-the-password")
    unknown = await login(anon, "nobody@example.com", "whatever-password")
    # Same status and message whether the email exists or not.
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()


async def test_login_is_rate_limited(anon: AsyncClient):
    await signup(anon, "rl@example.com", "RL Co")
    codes = [(await login(anon, "rl@example.com", "bad-password-x")).status_code for _ in range(11)]
    assert codes[:10] == [401] * 10
    assert codes[10] == 429


# ---------------------------------------------------------------- tokens & sessions


async def refresh(c: AsyncClient, token: str):
    return await c.post("/v1/auth/refresh", json={"refresh_token": token})


async def test_parallel_refresh_within_grace_gets_same_token(anon: AsyncClient):
    first = await signup(anon, "par@example.com", "Par Co")
    a = (await refresh(anon, first["refresh_token"])).json()
    b = await refresh(anon, first["refresh_token"])  # e.g. a prefetch fired at the same moment
    assert b.status_code == 200
    assert b.json()["refresh_token"] == a["refresh_token"]
    # The session is intact and keeps rotating normally.
    assert (await refresh(anon, a["refresh_token"])).status_code == 200


async def test_refresh_rotates_and_detects_reuse(anon: AsyncClient):
    first = await signup(anon, "rot@example.com", "Rot Co")
    second = await refresh(anon, first["refresh_token"])
    assert second.status_code == 200
    second = second.json()
    assert second["refresh_token"] != first["refresh_token"]

    # After the grace window, replaying the old token is treated as theft: the session ends...
    async with control_sessionmaker()() as control:
        await control.execute(
            update(AuthSession).values(rotated_at=datetime.now(UTC) - timedelta(minutes=5))
        )
        await control.commit()
    replay = await refresh(anon, first["refresh_token"])
    assert replay.status_code == 401
    # ...so the legitimate newer token stops working too, and so does its access token.
    after = await anon.post("/v1/auth/refresh", json={"refresh_token": second["refresh_token"]})
    assert after.status_code == 401
    assert (await anon.get("/v1/auth/me", headers=bearer(second))).status_code == 401


async def test_logout_ends_session_immediately(anon: AsyncClient):
    tokens = await signup(anon, "out@example.com", "Out Co")
    assert (await anon.get("/v1/shipments", headers=bearer(tokens))).status_code == 200
    resp = await anon.post("/v1/auth/logout", json={"refresh_token": tokens["refresh_token"]})
    assert resp.status_code == 204
    # The access token is still unexpired, but its session is gone.
    assert (await anon.get("/v1/shipments", headers=bearer(tokens))).status_code == 401
    refresh = await anon.post("/v1/auth/refresh", json={"refresh_token": tokens["refresh_token"]})
    assert refresh.status_code == 401


async def test_list_and_revoke_other_sessions(anon: AsyncClient):
    await signup(anon, "dev@example.com", "Dev Co")
    laptop = (await login(anon, "dev@example.com")).json()
    phone = (await login(anon, "dev@example.com")).json()
    sessions = (await anon.get("/v1/auth/sessions", headers=bearer(laptop))).json()
    assert len(sessions) == 3 and sum(s["current"] for s in sessions) == 1

    revoked = await anon.post("/v1/auth/sessions/revoke-others", headers=bearer(laptop))
    assert revoked.json()["revoked"] == 2
    assert (await anon.get("/v1/auth/me", headers=bearer(phone))).status_code == 401
    assert (await anon.get("/v1/auth/me", headers=bearer(laptop))).status_code == 200


# ---------------------------------------------------------------- password reset


async def test_password_reset_flow(anon: AsyncClient):
    old = await signup(anon, "pw@example.com", "PW Co")
    assert (
        await anon.post("/v1/auth/password/forgot", json={"email": "pw@example.com"})
    ).status_code == 202
    token = last_link().split("token=")[1]

    new_password = "a-brand-new-password"
    resp = await anon.post(
        "/v1/auth/password/reset", json={"token": token, "password": new_password}
    )
    assert resp.status_code == 204
    # Resetting signs out every existing session.
    assert (await anon.get("/v1/auth/me", headers=bearer(old))).status_code == 401
    assert (await login(anon, "pw@example.com")).status_code == 401
    assert (await login(anon, "pw@example.com", new_password)).status_code == 200
    # The link works once.
    again = await anon.post(
        "/v1/auth/password/reset", json={"token": token, "password": "another-password-1"}
    )
    assert again.status_code == 400


async def test_forgot_password_does_not_reveal_accounts(anon: AsyncClient):
    resp = await anon.post("/v1/auth/password/forgot", json={"email": "ghost@example.com"})
    assert resp.status_code == 202
    assert len(get_dev_mailbox().messages) == 0


# ---------------------------------------------------------------- invitations & roles


async def invite_and_accept(owner: AsyncClient, anon: AsyncClient, email: str, role: str) -> dict:
    resp = await owner.post("/v1/org/invitations", json={"email": email, "role": role})
    assert resp.status_code == 201, resp.text
    token = last_link().rsplit("/", 1)[1]
    preview = (await anon.get(f"/v1/auth/invitations/{token}")).json()
    assert preview["organization_name"] == "Company A" and preview["role"] == role
    accepted = await anon.post(
        "/v1/auth/invitations/accept",
        json={"token": token, "password": PASSWORD, "name": "New Teammate"},
    )
    assert accepted.status_code == 200, accepted.text
    return accepted.json()


async def test_invited_teammate_shares_company_data(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    await client.post("/v1/shipments", json=shipment_payload(customer_id))
    tokens = await invite_and_accept(client, anon, "teammate@example.com", "dispatcher")
    me = (await anon.get("/v1/auth/me", headers=bearer(tokens))).json()
    assert me["role"] == "dispatcher" and me["organization"]["name"] == "Company A"
    # Same company database as the owner.
    assert (await anon.get("/v1/shipments", headers=bearer(tokens))).json()["total"] == 1
    members = (await client.get("/v1/org/members")).json()
    assert {m["role"] for m in members} == {"owner", "dispatcher"}


async def test_invitation_link_works_once(client: AsyncClient, anon: AsyncClient):
    await invite_and_accept(client, anon, "once@example.com", "viewer")
    token = last_link().rsplit("/", 1)[1]
    assert (await anon.get(f"/v1/auth/invitations/{token}")).status_code == 404


async def test_existing_user_joins_second_workspace_and_switches(
    client: AsyncClient, other_client: AsyncClient, anon: AsyncClient
):
    # The owner of Company B is invited into Company A and accepts with their own password.
    await client.post("/v1/org/invitations", json={"email": "owner@b.example.com", "role": "admin"})
    token = last_link().rsplit("/", 1)[1]
    assert (await anon.get(f"/v1/auth/invitations/{token}")).json()["existing_account"] is True
    wrong = await anon.post(
        "/v1/auth/invitations/accept", json={"token": token, "password": "nope-nope-nope"}
    )
    assert wrong.status_code == 401
    joined = (
        await anon.post("/v1/auth/invitations/accept", json={"token": token, "password": PASSWORD})
    ).json()

    me = (await anon.get("/v1/auth/me", headers=bearer(joined))).json()
    assert me["organization"]["name"] == "Company A"
    assert sorted(w["name"] for w in me["workspaces"]) == ["Company A", "Company B"]

    b_id = next(w["tenant_id"] for w in me["workspaces"] if w["name"] == "Company B")
    switched = (
        await anon.post("/v1/auth/switch", json={"tenant_id": b_id}, headers=bearer(joined))
    ).json()
    assert (await anon.get("/v1/auth/me", headers=bearer(switched))).json()["role"] == "owner"


async def test_viewer_is_read_only(client: AsyncClient, anon: AsyncClient, customer_id: str):
    tokens = await invite_and_accept(client, anon, "viewer@example.com", "viewer")
    assert (await anon.get("/v1/shipments", headers=bearer(tokens))).status_code == 200
    blocked = await anon.post(
        "/v1/shipments", json=shipment_payload(customer_id), headers=bearer(tokens)
    )
    assert blocked.status_code == 403


async def test_only_admins_manage_the_team(client: AsyncClient, anon: AsyncClient):
    tokens = await invite_and_accept(client, anon, "disp@example.com", "dispatcher")
    resp = await anon.post(
        "/v1/org/invitations",
        json={"email": "x@example.com", "role": "viewer"},
        headers=bearer(tokens),
    )
    assert resp.status_code == 403
    owner_invite = await client.post(
        "/v1/org/invitations", json={"email": "y@example.com", "role": "owner"}
    )
    assert owner_invite.status_code == 403


async def test_removed_member_is_signed_out_at_once(client: AsyncClient, anon: AsyncClient):
    tokens = await invite_and_accept(client, anon, "gone@example.com", "dispatcher")
    member = next(
        m for m in (await client.get("/v1/org/members")).json() if m["email"] == "gone@example.com"
    )
    assert (await client.delete(f"/v1/org/members/{member['user_id']}")).status_code == 204
    assert (await anon.get("/v1/shipments", headers=bearer(tokens))).status_code == 401


async def test_role_change_applies_immediately(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    tokens = await invite_and_accept(client, anon, "promo@example.com", "viewer")
    member = next(
        m for m in (await client.get("/v1/org/members")).json() if m["email"] == "promo@example.com"
    )
    await client.patch(f"/v1/org/members/{member['user_id']}", json={"role": "dispatcher"})
    # Same access token, new role: no need to sign in again.
    created = await anon.post(
        "/v1/shipments", json=shipment_payload(customer_id), headers=bearer(tokens)
    )
    assert created.status_code == 201


async def test_security_events_are_recorded(client: AsyncClient, anon: AsyncClient):
    await login(anon, "owner@a.example.com", "wrong-password-1")
    await client.post("/v1/org/invitations", json={"email": "z@example.com", "role": "viewer"})
    kinds = [e["kind"] for e in (await client.get("/v1/org/events")).json()]
    assert "member_invited" in kinds and "signup" in kinds


async def test_timestamps_are_utc_aware(client: AsyncClient):
    # SQLite returns naive datetimes; the API must still send an explicit UTC offset,
    # or browsers read the time as local.
    members = (await client.get("/v1/org/members")).json()
    stamp = members[0]["last_active_at"]
    assert stamp.endswith("Z") or stamp.endswith("+00:00"), stamp
