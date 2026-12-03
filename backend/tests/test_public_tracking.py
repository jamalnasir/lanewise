"""The public ETA page: signed share links, no sign-in, nothing private in the answer."""

import uuid

from httpx import AsyncClient

from app.modules.tracking import public
from app.modules.tracking.share import read_share_token, share_token
from tests.conftest import shipment_payload
from tests.test_inbox import _customer, _shipment

ALLOWED = {
    "company",
    "brand_color",  # the company's color for buttons and links
    "logo_version",  # whether (and which) company logo to show
    "can_rate",  # delivered recently: the customer may rate it
    "feedback",  # their earlier answer, if any
    "temperature",  # cold chain: range and whether sensors kept it (null without sensors)
    "number",
    "status",
    "eta",
    "delivery_window_start",
    "delivery_window_end",
    "origin_city",
    "origin_region",
    "destination_city",
    "destination_region",
    "progress",
    "events",
}


def _token(s: dict) -> str:
    return s["share_url"].rsplit("/track/", 1)[1]


def test_token_round_trip_and_tampering():
    t, s = uuid.uuid4(), uuid.uuid4()
    token = share_token(t, s)
    assert read_share_token(token) == (t, s)
    assert share_token(t, s) == token  # stable: the same link every time
    # Any changed character breaks the signature.
    for i in (0, 20, len(token) - 1):
        flipped = token[:i] + ("A" if token[i] != "A" else "B") + token[i + 1 :]
        assert read_share_token(flipped) is None
    assert read_share_token("") is None
    assert read_share_token(token + "AAAA") is None
    assert read_share_token("not a token at all, not even close to the format!!") is None


async def test_public_page_without_sign_in(client: AsyncClient, anon: AsyncClient):
    c = await _customer(client)
    s = await _shipment(client, c["id"], "assigned", "picked_up", "in_transit")
    assert s["share_url"].startswith("http") and "/track/" in s["share_url"]

    resp = await anon.get(f"/v1/public/track/{_token(s)}")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == ALLOWED
    assert body["number"] == s["number"] and body["status"] == "in_transit"
    assert body["company"] == "Company A"
    assert body["origin_city"] == "Oakland" and body["destination_city"] == "San Jose"
    assert 0 < body["progress"] <= 1
    assert body["events"][0]["description"] == "In transit"
    assert set(body["events"][0]) == {"description", "city", "occurred_at"}
    # Nothing private: no prices, contacts, phones, addresses, customer or driver names.
    text = resp.text
    for private in ("Harbor Goods", "Laura", "555-0101", "rate_amount", "Oakland DC", "Store 12"):
        assert private not in text


async def test_bad_tampered_and_other_company_tokens_are_404(
    client: AsyncClient, other_client: AsyncClient, anon: AsyncClient
):
    c = await _customer(client)
    s = await _shipment(client, c["id"])
    token = _token(s)
    tampered = token[:-1] + ("A" if token[-1] != "A" else "B")
    assert (await anon.get(f"/v1/public/track/{tampered}")).status_code == 404
    assert (await anon.get("/v1/public/track/nope")).status_code == 404

    # A validly signed token naming this shipment under another company finds nothing.
    oc = await _customer(other_client)
    other_tid = _tenant(_token(await _shipment(other_client, oc["id"])))
    assert other_tid != _tenant(token)
    forged = share_token(other_tid, uuid.UUID(s["id"]))
    assert (await anon.get(f"/v1/public/track/{forged}")).status_code == 404
    # And an unknown company id is a 404 too, not an error.
    unknown = share_token(uuid.uuid4(), uuid.UUID(s["id"]))
    assert (await anon.get(f"/v1/public/track/{unknown}")).status_code == 404

    # Drafts have no public page.
    draft = (
        await client.post("/v1/shipments", json={**shipment_payload(c["id"]), "book": False})
    ).json()
    assert draft["share_url"] == ""
    hidden = share_token(_tenant(token), uuid.UUID(draft["id"]))
    assert (await anon.get(f"/v1/public/track/{hidden}")).status_code == 404


def _tenant(token: str) -> uuid.UUID:
    ids = read_share_token(token)
    assert ids
    return ids[0]


async def test_public_page_is_rate_limited(client: AsyncClient, anon: AsyncClient, monkeypatch):
    c = await _customer(client)
    s = await _shipment(client, c["id"])
    monkeypatch.setattr(public.public_token_limiter, "limit", 3)
    for _ in range(3):
        assert (await anon.get(f"/v1/public/track/{_token(s)}")).status_code == 200
    limited = await anon.get(f"/v1/public/track/{_token(s)}")
    assert limited.status_code == 429 and limited.headers["Retry-After"]


async def test_inbox_link_token_uses_public_page(client: AsyncClient):
    c = await _customer(client)
    s = await _shipment(client, c["id"], "assigned", "picked_up")
    r = (
        await client.post(
            "/v1/inbox/templates/render",
            json={"body": "Track {shipment}: {link}", "shipment_id": s["id"]},
        )
    ).json()
    assert r["missing"] == []
    assert r["body"] == f"Track {s['number']}: {s['share_url']}"
