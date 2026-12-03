"""Two-step verification in the customer portal: setup with an authenticator app, the code
step at sign-in, recovery codes, password links that need a code too, and turning it off."""

import re

from httpx import AsyncClient

from app.core import mfa
from app.core.email import get_dev_mailbox
from app.core.ratelimit import login_limiter, mfa_limiter
from tests.test_portal import NEW_PASSWORD, _as, _portal_user, _slug


def _code(secret: str, ahead: int = 0) -> str:
    return mfa.code_at(secret, mfa.current_step() + ahead)


async def _login(anon: AsyncClient, slug: str, email: str, password: str = NEW_PASSWORD):
    return await anon.post(
        f"/v1/portal/companies/{slug}/login", json={"email": email, "password": password}
    )


async def test_setup_sign_in_with_a_code_and_recovery_codes(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    login_limiter.reset()
    mfa_limiter.reset()
    email = "2fa@retail.example"
    access = await _portal_user(client, anon, customer_id, email)
    slug = await _slug(client)
    assert (await anon.get("/v1/portal/two-factor", headers=_as(access))).json() == {
        "enabled": False,
        "recovery_codes_left": 0,
        "required": False,
    }
    setup = (await anon.post("/v1/portal/two-factor/setup", headers=_as(access))).json()
    secret = setup["secret"]
    # The app lists it under the company's customer-facing name.
    assert setup["otpauth_uri"].startswith("otpauth://totp/Company%20A%3A2fa%40retail.example?")
    assert "issuer=Company+A" in setup["otpauth_uri"]
    wrong = await anon.post(
        "/v1/portal/two-factor/enable", json={"code": "000000"}, headers=_as(access)
    )
    assert wrong.status_code == 400
    on = await anon.post(
        "/v1/portal/two-factor/enable", json={"code": _code(secret)}, headers=_as(access)
    )
    assert on.status_code == 200, on.text
    codes = on.json()["recovery_codes"]
    assert len(codes) == 10
    status = (await anon.get("/v1/portal/two-factor", headers=_as(access))).json()
    assert status == {"enabled": True, "recovery_codes_left": 10, "required": False}
    staff = (await client.get(f"/v1/customers/{customer_id}/portal-users")).json()
    assert staff[0]["two_factor_enabled"] is True

    # Password alone isn't enough any more.
    step1 = await _login(anon, slug, email)
    assert step1.status_code == 200 and step1.json()["mfa_required"] is True
    token = step1.json()["mfa_token"]
    assert (await anon.get("/v1/portal/me", headers=_as(token))).status_code == 401
    verify = f"/v1/portal/companies/{slug}/login/verify"
    replay = await anon.post(verify, json={"mfa_token": token, "code": _code(secret)})
    assert replay.status_code == 400  # the code used to turn it on can't be used again
    ok = await anon.post(verify, json={"mfa_token": token, "code": _code(secret, 1)})
    assert ok.status_code == 200 and ok.json()["access_token"]
    assert (
        await anon.get("/v1/portal/me", headers=_as(ok.json()["access_token"]))
    ).status_code == 200

    # A recovery code works once.
    mfa_limiter.reset()  # five tries per window: plenty for a person
    token = (await _login(anon, slug, email)).json()["mfa_token"]
    assert (await anon.post(verify, json={"mfa_token": token, "code": codes[0]})).status_code == 200
    token = (await _login(anon, slug, email)).json()["mfa_token"]
    assert (await anon.post(verify, json={"mfa_token": token, "code": codes[0]})).status_code == 400
    assert (await anon.get("/v1/portal/two-factor", headers=_as(access))).json()[
        "recovery_codes_left"
    ] == 9
    bad = await anon.post(verify, json={"mfa_token": "not-a-real-token-at-all", "code": codes[1]})
    assert bad.status_code == 400

    # New recovery codes replace the old ones.
    mfa_limiter.reset()  # five tries per window: plenty for a person
    fresh = await anon.post(
        "/v1/portal/two-factor/recovery-codes", json={"code": codes[1]}, headers=_as(access)
    )
    assert fresh.status_code == 200 and codes[2] not in fresh.json()["recovery_codes"]
    token = (await _login(anon, slug, email)).json()["mfa_token"]
    assert (await anon.post(verify, json={"mfa_token": token, "code": codes[2]})).status_code == 400


async def test_reset_links_need_a_code_and_turning_it_off(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    login_limiter.reset()
    mfa_limiter.reset()
    email = "2fa-reset@retail.example"
    access = await _portal_user(client, anon, customer_id, email)
    slug = await _slug(client)
    secret = (await anon.post("/v1/portal/two-factor/setup", headers=_as(access))).json()["secret"]
    codes = (
        await anon.post(
            "/v1/portal/two-factor/enable", json={"code": _code(secret)}, headers=_as(access)
        )
    ).json()["recovery_codes"]

    await anon.post(f"/v1/portal/companies/{slug}/forgot-password", json={"email": email})
    msg = [m for m in get_dev_mailbox().messages if m.to == email][0]  # newest first
    token = re.search(r"/portal/set-password/([\w-]+)", msg.link).group(1)
    assert (await anon.get(f"/v1/portal/links/{token}")).json()["two_factor"] is True
    no_code = await anon.post(f"/v1/portal/links/{token}", json={"password": "brand-new-pass-1"})
    assert no_code.status_code == 400
    with_code = await anon.post(
        f"/v1/portal/links/{token}", json={"password": "brand-new-pass-1", "code": codes[0]}
    )
    assert with_code.status_code == 200, with_code.text
    access = with_code.json()["access_token"]

    off = "/v1/portal/two-factor/disable"
    bad_pw = await anon.post(off, json={"password": "nope", "code": codes[1]}, headers=_as(access))
    assert bad_pw.status_code == 400
    done = await anon.post(
        off, json={"password": "brand-new-pass-1", "code": codes[2]}, headers=_as(access)
    )
    assert done.status_code == 200 and done.json()["enabled"] is False
    plain = await _login(anon, slug, email, "brand-new-pass-1")
    assert "access_token" in plain.json()


async def test_reinvited_users_start_without_two_step(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    login_limiter.reset()
    mfa_limiter.reset()
    email = "2fa-back@retail.example"
    access = await _portal_user(client, anon, customer_id, email)
    secret = (await anon.post("/v1/portal/two-factor/setup", headers=_as(access))).json()["secret"]
    await anon.post(
        "/v1/portal/two-factor/enable", json={"code": _code(secret)}, headers=_as(access)
    )
    (u,) = (await client.get(f"/v1/customers/{customer_id}/portal-users")).json()
    await client.delete(f"/v1/customers/{customer_id}/portal-users/{u['id']}")
    back = await client.post(f"/v1/customers/{customer_id}/portal-users", json={"email": email})
    assert back.json()["two_factor_enabled"] is False  # lost phone: remove and invite again


CHROME_WIN = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"
)
SAFARI_IPHONE = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 "
    "Version/18.0 Mobile/15E148 Safari/604.1"
)


async def test_signed_in_devices_and_signing_them_out(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    login_limiter.reset()
    email = "devices@retail.example"
    first = await _portal_user(client, anon, customer_id, email)
    slug = await _slug(client)

    async def sign_in(agent: str) -> str:
        r = await anon.post(
            f"/v1/portal/companies/{slug}/login",
            json={"email": email, "password": NEW_PASSWORD},
            headers={"User-Agent": agent},
        )
        return r.json()["access_token"]

    laptop = await sign_in(CHROME_WIN)
    phone = await sign_in(SAFARI_IPHONE)
    listed = (await anon.get("/v1/portal/sessions", headers=_as(laptop))).json()
    assert len(listed) == 3  # the invitation's sign-in, the laptop and the phone
    devices = {d["device"] for d in listed}
    assert {"Chrome on Windows", "Safari on iPhone"} <= devices
    (me,) = [d for d in listed if d["current"]]
    assert me["device"] == "Chrome on Windows" and me["last_used_at"]

    other = await _portal_user(client, anon, customer_id, "someone-else@retail.example")
    theirs = (await anon.get("/v1/portal/sessions", headers=_as(other))).json()[0]["id"]
    nope = await anon.post(f"/v1/portal/sessions/{theirs}/revoke", headers=_as(laptop))
    assert nope.status_code == 404  # only your own devices

    phone_id = next(d["id"] for d in listed if d["device"] == "Safari on iPhone")
    out = await anon.post(f"/v1/portal/sessions/{phone_id}/revoke", headers=_as(laptop))
    assert out.status_code == 204
    assert (await anon.get("/v1/portal/me", headers=_as(phone))).status_code == 401
    others = (await anon.post("/v1/portal/sessions/revoke-others", headers=_as(laptop))).json()
    assert others == {"revoked": 1}  # the invitation's session
    assert (await anon.get("/v1/portal/me", headers=_as(first))).status_code == 401
    left = (await anon.get("/v1/portal/sessions", headers=_as(laptop))).json()
    assert [d["current"] for d in left] == [True]
    me_id = left[0]["id"]
    await anon.post(f"/v1/portal/sessions/{me_id}/revoke", headers=_as(laptop))
    assert (await anon.get("/v1/portal/me", headers=_as(laptop))).status_code == 401


async def test_company_can_require_two_step_for_portal_users(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    login_limiter.reset()
    mfa_limiter.reset()
    email = "required@retail.example"
    access = await _portal_user(client, anon, customer_id, email)
    assert (await anon.get("/v1/portal/shipments", headers=_as(access))).status_code == 200

    key = (await client.post("/v1/api-keys", json={"name": "w", "access": "write"})).json()[
        "secret"
    ]
    not_admin = await anon.patch(
        "/v1/org",
        json={"require_portal_two_factor": True},
        headers={"Authorization": f"Bearer {key}"},
    )
    assert not_admin.status_code == 403
    on = await client.patch("/v1/org", json={"require_portal_two_factor": True})
    assert on.status_code == 200 and on.json()["require_portal_two_factor"] is True

    # Signed in, but only setup is reachable until two-step is on.
    blocked = await anon.get("/v1/portal/shipments", headers=_as(access))
    assert blocked.status_code == 403 and blocked.json()["error"]["code"] == "two_factor_required"
    me = (await anon.get("/v1/portal/me", headers=_as(access))).json()
    assert me["two_factor_setup_required"] is True
    assert (await anon.get("/v1/portal/sessions", headers=_as(access))).status_code == 200
    secret = (await anon.post("/v1/portal/two-factor/setup", headers=_as(access))).json()["secret"]
    enabled = await anon.post(
        "/v1/portal/two-factor/enable", json={"code": _code(secret)}, headers=_as(access)
    )
    assert enabled.status_code == 200
    assert (await anon.get("/v1/portal/shipments", headers=_as(access))).status_code == 200
    me = (await anon.get("/v1/portal/me", headers=_as(access))).json()
    assert me["two_factor_setup_required"] is False

    # While required, it can't be turned off.
    codes = enabled.json()["recovery_codes"]
    keep = await anon.post(
        "/v1/portal/two-factor/disable",
        json={"password": NEW_PASSWORD, "code": codes[0]},
        headers=_as(access),
    )
    assert keep.status_code == 403
    await client.patch("/v1/org", json={"require_portal_two_factor": False})
    audit = (await client.get("/v1/audit")).text
    assert "portal two-step policy" in audit
