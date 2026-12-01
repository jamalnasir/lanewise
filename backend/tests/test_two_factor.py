"""Two-factor authentication: enrollment, two-step sign-in, recovery codes, workspace policy."""

from httpx import AsyncClient

from app.core import mfa
from app.core.email import get_dev_mailbox
from tests.conftest import PASSWORD, shipment_payload


def bearer(tokens: dict) -> dict:
    return {"Authorization": f"Bearer {tokens['access_token']}"}


def next_code(secret: str) -> str:
    """A code for the next 30-second step: valid (clock drift window) and never the one
    just used, so tests don't trip replay protection."""
    return mfa.code_at(secret, mfa.current_step() + 1)


async def enroll(c: AsyncClient, headers: dict | None = None) -> tuple[str, list[str]]:
    setup = (await c.post("/v1/auth/two-factor/setup", headers=headers)).json()
    assert setup["otpauth_uri"].startswith("otpauth://totp/Lanewise")
    secret = setup["secret"]
    enabled = await c.post(
        "/v1/auth/two-factor/enable",
        json={"code": mfa.code_at(secret, mfa.current_step())},
        headers=headers,
    )
    assert enabled.status_code == 200, enabled.text
    return secret, enabled.json()["recovery_codes"]


async def login(c: AsyncClient, email: str):
    return await c.post("/v1/auth/login", json={"email": email, "password": PASSWORD})


# ---------------------------------------------------------------- enrollment


async def test_enrollment_needs_a_working_code(client: AsyncClient):
    setup = (await client.post("/v1/auth/two-factor/setup")).json()
    wrong = await client.post("/v1/auth/two-factor/enable", json={"code": "000000"})
    assert wrong.status_code == 400
    ok = await client.post(
        "/v1/auth/two-factor/enable",
        json={"code": mfa.code_at(setup["secret"], mfa.current_step())},
    )
    codes = ok.json()["recovery_codes"]
    assert len(codes) == 10 and all(len(c) == 11 and c[5] == "-" for c in codes)

    status = (await client.get("/v1/auth/two-factor")).json()
    assert status["enabled"] is True and status["recovery_codes_remaining"] == 10
    assert (await client.get("/v1/auth/me")).json()["two_factor_enabled"] is True
    members = (await client.get("/v1/org/members")).json()
    assert members[0]["two_factor_enabled"] is True


# ---------------------------------------------------------------- two-step sign-in


async def test_sign_in_asks_for_second_factor(client: AsyncClient, anon: AsyncClient):
    secret, _ = await enroll(client)
    first = (await login(anon, "owner@a.example.com")).json()
    assert first["mfa_required"] is True and "access_token" not in first

    # The challenge token is not a session: it can't call the API.
    assert (
        await anon.get("/v1/auth/me", headers={"Authorization": f"Bearer {first['mfa_token']}"})
    ).status_code == 401

    wrong = await anon.post(
        "/v1/auth/login/verify", json={"mfa_token": first["mfa_token"], "code": "123456"}
    )
    assert wrong.status_code == 401
    code = next_code(secret)
    ok = await anon.post(
        "/v1/auth/login/verify", json={"mfa_token": first["mfa_token"], "code": code}
    )
    assert ok.status_code == 200
    assert (await anon.get("/v1/shipments", headers=bearer(ok.json()))).status_code == 200

    # The same code can't be used twice (replay).
    again = (await login(anon, "owner@a.example.com")).json()
    replay = await anon.post(
        "/v1/auth/login/verify", json={"mfa_token": again["mfa_token"], "code": code}
    )
    assert replay.status_code == 401


async def test_recovery_code_works_once(client: AsyncClient, anon: AsyncClient):
    _, codes = await enroll(client)
    for expected in (200, 401):
        challenge = (await login(anon, "owner@a.example.com")).json()
        resp = await anon.post(
            "/v1/auth/login/verify",
            json={"mfa_token": challenge["mfa_token"], "code": codes[0].upper()},
        )
        assert resp.status_code == expected
    assert (await client.get("/v1/auth/two-factor")).json()["recovery_codes_remaining"] == 9


async def test_second_factor_attempts_are_limited(client: AsyncClient, anon: AsyncClient):
    await enroll(client)
    challenge = (await login(anon, "owner@a.example.com")).json()
    statuses = [
        (
            await anon.post(
                "/v1/auth/login/verify",
                json={"mfa_token": challenge["mfa_token"], "code": "111111"},
            )
        ).status_code
        for _ in range(6)
    ]
    # 5 code checks per account per 10 minutes, shared by every endpoint that checks a code;
    # enrolling above used one of them.
    assert statuses == [401] * 4 + [429, 429]


async def test_new_recovery_codes_replace_old_ones(client: AsyncClient, anon: AsyncClient):
    secret, old = await enroll(client)
    new = (
        await client.post("/v1/auth/two-factor/recovery-codes", json={"code": next_code(secret)})
    ).json()
    assert set(new["recovery_codes"]).isdisjoint(old)
    challenge = (await login(anon, "owner@a.example.com")).json()
    stale = await anon.post(
        "/v1/auth/login/verify", json={"mfa_token": challenge["mfa_token"], "code": old[0]}
    )
    assert stale.status_code == 401


async def test_disable_needs_password_and_code(client: AsyncClient, anon: AsyncClient):
    _, codes = await enroll(client)
    no_pw = await client.post(
        "/v1/auth/two-factor/disable", json={"password": "wrong-password", "code": codes[0]}
    )
    assert no_pw.status_code == 401
    ok = await client.post(
        "/v1/auth/two-factor/disable", json={"password": PASSWORD, "code": codes[1]}
    )
    assert ok.status_code == 204
    # Back to one-step sign-in.
    assert "access_token" in (await login(anon, "owner@a.example.com")).json()


# ---------------------------------------------------------------- workspace policy


async def invite_member(owner: AsyncClient, anon: AsyncClient, email: str) -> dict:
    await owner.post("/v1/org/invitations", json={"email": email, "role": "dispatcher"})
    token = get_dev_mailbox().messages[0].link.rsplit("/", 1)[1]
    resp = await anon.post(
        "/v1/auth/invitations/accept", json={"token": token, "password": PASSWORD, "name": "Member"}
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def test_workspace_can_require_two_factor(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    member = await invite_member(client, anon, "member@example.com")

    # An admin can't require it before securing their own account (they'd lock themselves out).
    blocked = await client.patch("/v1/org", json={"require_two_factor": True})
    assert blocked.status_code == 403
    await enroll(client)
    assert (await client.patch("/v1/org", json={"require_two_factor": True})).status_code == 200

    # The member without two-factor is stopped at business data, but can still set it up.
    gated = await anon.get("/v1/shipments", headers=bearer(member))
    assert gated.status_code == 403 and gated.json()["error"]["code"] == "two_factor_required"
    me = (await anon.get("/v1/auth/me", headers=bearer(member))).json()
    assert (
        me["two_factor_setup_required"] is True and me["organization"]["require_two_factor"] is True
    )

    secret, codes = await enroll(anon, headers=bearer(member))
    assert (await anon.get("/v1/shipments", headers=bearer(member))).status_code == 200

    # While the workspace requires it, the member can't turn it off.
    off = await anon.post(
        "/v1/auth/two-factor/disable",
        json={"password": PASSWORD, "code": codes[0]},
        headers=bearer(member),
    )
    assert off.status_code == 403
    # The owner (already enrolled) still works normally.
    assert (
        await client.post("/v1/shipments", json=shipment_payload(customer_id))
    ).status_code == 201


async def test_existing_account_with_two_factor_needs_code_to_accept_invite(
    client: AsyncClient, other_client: AsyncClient, anon: AsyncClient
):
    secret, _ = await enroll(other_client)  # owner of Company B
    await client.post("/v1/org/invitations", json={"email": "owner@b.example.com", "role": "admin"})
    token = get_dev_mailbox().messages[0].link.rsplit("/", 1)[1]

    no_code = await anon.post(
        "/v1/auth/invitations/accept", json={"token": token, "password": PASSWORD}
    )
    assert no_code.status_code == 401 and no_code.json()["error"]["code"] == "mfa_required"
    ok = await anon.post(
        "/v1/auth/invitations/accept",
        json={"token": token, "password": PASSWORD, "code": next_code(secret)},
    )
    assert ok.status_code == 200
