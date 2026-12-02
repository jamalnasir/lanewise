"""Uploading, serving and removing a vehicle's photo."""

import base64
import io

from httpx import AsyncClient
from PIL import Image


def _webp(content: bytes) -> Image.Image:
    img = Image.open(io.BytesIO(content))
    assert img.format == "WEBP"
    return img


def _jpeg_with_exif(w: int, h: int, orientation: int = 1) -> bytes:
    exif = Image.Exif()
    exif[0x0112] = orientation  # Orientation
    exif[0x010F] = "PhoneMaker"  # Make: must not survive
    out = io.BytesIO()
    Image.new("RGB", (w, h), (200, 30, 30)).save(out, "JPEG", exif=exif.tobytes())
    return out.getvalue()


def _png(w: int = 1, h: int = 1) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (w, h), (20, 20, 20)).save(out, "PNG")
    return out.getvalue()


PNG = _png()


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
    assert got.status_code == 200 and got.headers["content-type"] == "image/webp"
    assert _webp(got.content).size == (1, 1)  # never scaled up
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
    fake = {"content_type": "image/png", "data_base64": base64.b64encode(b"nope" * 50).decode()}
    r = await client.put(f"/v1/vehicles/{v['id']}/photo", json=fake)
    assert r.status_code == 400 and "image" in r.json()["error"]["message"]


async def test_big_phone_photo_is_shrunk_turned_upright_and_stripped(client: AsyncClient):
    v = (await client.post("/v1/vehicles", json={"code": "V-902"})).json()
    # 4000 x 2000 as stored, but EXIF orientation 6 says "rotate 90°": upright it's portrait.
    body = {
        "content_type": "image/jpeg",
        "data_base64": base64.b64encode(_jpeg_with_exif(4000, 2000, orientation=6)).decode(),
    }
    assert (await client.put(f"/v1/vehicles/{v['id']}/photo", json=body)).status_code == 200
    img = _webp((await client.get(f"/v1/vehicles/{v['id']}/photo")).content)
    assert img.size == (800, 1600)  # upright, longest side 1600
    assert not img.getexif() and "exif" not in img.info


async def test_transparent_cutouts_keep_their_transparency(client: AsyncClient):
    v = (await client.post("/v1/vehicles", json={"code": "V-903"})).json()
    out = io.BytesIO()
    Image.new("RGBA", (2400, 1200), (0, 0, 0, 0)).save(out, "PNG")
    body = {"content_type": "image/png", "data_base64": base64.b64encode(out.getvalue()).decode()}
    assert (await client.put(f"/v1/vehicles/{v['id']}/photo", json=body)).status_code == 200
    img = _webp((await client.get(f"/v1/vehicles/{v['id']}/photo")).content)
    assert img.size == (1600, 800) and img.mode == "RGBA"


async def test_driver_photo_upload_and_remove(client: AsyncClient):
    body = {"name": "Ana Photo", "skip_onboarding": True, "home_base": "Oakland"}
    d = (await client.post("/v1/drivers", json=body)).json()
    assert d["has_photo"] is False
    up = await client.put(
        f"/v1/drivers/{d['id']}/photo",
        json={"content_type": "image/png", "data_base64": base64.b64encode(PNG).decode()},
    )
    assert up.status_code == 200, up.text
    assert _webp((await client.get(f"/v1/drivers/{d['id']}/photo")).content).size == (1, 1)
    listed = (await client.get("/v1/drivers")).json()["items"]
    mine = next(x for x in listed if x["id"] == d["id"])
    assert mine["photo_version"] == up.json()["photo_version"]
    assert (await client.delete(f"/v1/drivers/{d['id']}/photo")).json()["has_photo"] is False
    assert (await client.get(f"/v1/drivers/{d['id']}/photo")).status_code == 404
