"""Uploading, serving and removing a vehicle's photo."""

import base64

from httpx import AsyncClient

PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
    "1f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082"
)


async def test_photo_upload_show_replace_and_remove(client: AsyncClient):
    v = (await client.post("/v1/vehicles", json={"code": "V-900", "kind": "Day cab"})).json()
    assert v["has_photo"] is False and v["photo_version"] == ""
    assert (await client.get(f"/v1/vehicles/{v['id']}/photo")).status_code == 404

    body = {"content_type": "image/png", "data_base64": base64.b64encode(PNG).decode()}
    up = await client.put(f"/v1/vehicles/{v['id']}/photo", json=body)
    assert up.status_code == 200, up.text
    first = up.json()["photo_version"]
    assert up.json()["has_photo"] is True and first

    got = await client.get(f"/v1/vehicles/{v['id']}/photo")
    assert got.status_code == 200 and got.content == PNG
    assert got.headers["content-type"] == "image/png"
    detail = (await client.get(f"/v1/vehicles/{v['id']}")).json()
    assert detail["has_photo"] is True and detail["photo_version"] == first
    listed = (await client.get("/v1/vehicles")).json()["items"]
    assert next(x for x in listed if x["id"] == v["id"])["has_photo"] is True

    again = await client.put(f"/v1/vehicles/{v['id']}/photo", json=body)
    assert again.json()["photo_version"] != first  # a new version for browsers to fetch

    gone = await client.delete(f"/v1/vehicles/{v['id']}/photo")
    assert gone.status_code == 200 and gone.json()["has_photo"] is False
    assert (await client.get(f"/v1/vehicles/{v['id']}/photo")).status_code == 404


async def test_photo_must_be_an_image(client: AsyncClient):
    v = (await client.post("/v1/vehicles", json={"code": "V-901"})).json()
    pdf = {"content_type": "application/pdf", "data_base64": base64.b64encode(b"%PDF").decode()}
    assert (await client.put(f"/v1/vehicles/{v['id']}/photo", json=pdf)).status_code == 400
    bad = {"content_type": "image/png", "data_base64": "not base64!"}
    assert (await client.put(f"/v1/vehicles/{v['id']}/photo", json=bad)).status_code == 400


async def test_driver_photo_upload_and_remove(client: AsyncClient):
    body = {"name": "Ana Photo", "skip_onboarding": True, "home_base": "Oakland"}
    d = (await client.post("/v1/drivers", json=body)).json()
    assert d["has_photo"] is False
    up = await client.put(
        f"/v1/drivers/{d['id']}/photo",
        json={"content_type": "image/png", "data_base64": base64.b64encode(PNG).decode()},
    )
    assert up.status_code == 200, up.text
    assert (await client.get(f"/v1/drivers/{d['id']}/photo")).content == PNG
    listed = (await client.get("/v1/drivers")).json()["items"]
    mine = next(x for x in listed if x["id"] == d["id"])
    assert mine["photo_version"] == up.json()["photo_version"]
    assert (await client.delete(f"/v1/drivers/{d['id']}/photo")).json()["has_photo"] is False
    assert (await client.get(f"/v1/drivers/{d['id']}/photo")).status_code == 404
