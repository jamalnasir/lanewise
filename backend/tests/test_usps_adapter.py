"""USPS adapter against a fake USPS server (httpx.MockTransport)."""

import base64
import json
from decimal import Decimal
from urllib.parse import parse_qs

import httpx
import pytest

from app.modules.carrier_gateway.adapters import usps
from app.modules.carrier_gateway.adapters.usps import UspsAdapter
from app.modules.carrier_gateway.base import Address, CarrierError, Parcel, RateRequest
from app.modules.tracking.normalize import TrackingStatus, normalize_status

TRACKING = "9400100000000000000000"
GROUND = "USPS_GROUND_ADVANTAGE|SP|MACHINABLE"
REQUEST = RateRequest(
    origin=Address(
        name="Oakland DC",
        line1="1450 Maritime St",
        city="Oakland",
        region="CA",
        postal_code="94607",
    ),
    destination=Address(
        name="Laura Bennett",
        company="Harborline Retail",
        line1="500 J St",
        city="Sacramento",
        region="CA",
        postal_code="95814-1234",
        phone="+1 (916) 555-0100",
    ),
    parcels=(Parcel(weight_lb=3.5, length_in=12, width_in=9, height_in=4),),
    reference="SL-40001",
)


def rate_option(mail_class: str, total: float, days: str | None, indicator: str = "SP") -> dict:
    option: dict = {
        "totalPrice": total,
        "rates": [
            {
                "mailClass": mail_class,
                "productName": mail_class.title(),
                "rateIndicator": indicator,
                "processingCategory": "MACHINABLE",
            }
        ],
    }
    if days:
        option["commitment"] = {"name": days}
    return option


class FakeUsps:
    def __init__(self, multipart: bool = False) -> None:
        self.multipart = multipart
        self.payment_calls = 0
        self.deleted: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/oauth2/v3/token":
            form = parse_qs(request.content.decode())
            if form.get("client_secret") == ["wrong"]:
                return httpx.Response(
                    401, json={"error": "invalid_client", "error_description": "Bad client"}
                )
            return httpx.Response(200, json={"access_token": "tok", "expires_in": 28800})
        assert request.headers["authorization"] == "Bearer tok"
        if path == "/payments/v3/payment-authorization":
            self.payment_calls += 1
            roles = json.loads(request.content)["roles"]
            assert [r["roleName"] for r in roles] == ["PAYER", "LABEL_OWNER"]
            assert roles[0] == {
                "roleName": "PAYER",
                "CRID": "56982563",
                "MID": "903110981",
                "manifestMID": "903110981",
                "accountType": "EPS",
                "accountNumber": "1000405525",
            }
            return httpx.Response(200, json={"paymentAuthorizationToken": "pay-token"})
        if path == "/shipments/v3/options/search":
            body = json.loads(request.content)
            assert body["originZIPCode"] == "94607" and body["destinationZIPCode"] == "95814"
            assert body["packageDescription"]["mailClass"] == "ALL"
            assert body["pricingOptions"][0]["paymentAccount"]["accountNumber"] == "1000405525"
            return httpx.Response(
                200,
                json={
                    "pricingOptions": [
                        {
                            "shippingOptions": [
                                {
                                    "mailClass": "USPS_GROUND_ADVANTAGE",
                                    "rateOptions": [
                                        rate_option("USPS_GROUND_ADVANTAGE", 9.85, "3 Days"),
                                        rate_option("USPS_GROUND_ADVANTAGE", 11.2, "3 Days", "CP"),
                                    ],
                                },
                                {
                                    "mailClass": "PRIORITY_MAIL",
                                    "rateOptions": [rate_option("PRIORITY_MAIL", 12.4, "2 Days")],
                                },
                            ]
                        }
                    ]
                },
            )
        if path == "/labels/v3/label":
            assert request.headers["X-Payment-Authorization-Token"] == "pay-token"
            body = json.loads(request.content)
            pkg = body["packageDescription"]
            assert (pkg["mailClass"], pkg["rateIndicator"]) == ("USPS_GROUND_ADVANTAGE", "SP")
            assert body["toAddress"]["ZIPCode"] == "95814"
            assert body["toAddress"]["ZIPPlus4"] == "1234"
            assert body["toAddress"]["firstName"] == "Laura"
            assert body["toAddress"]["firm"] == "Harborline Retail"
            assert body["toAddress"]["phone"] == "9165550100"
            fmt = body["imageInfo"]["imageType"]
            label = b"%PDF-1.7 usps" if fmt == "PDF" else b"^XA^FDusps^XZ"
            metadata = {"trackingNumber": TRACKING, "postage": 9.85, "SKU": "DUXP0XXXXC03040"}
            if not self.multipart:
                return httpx.Response(
                    200,
                    json={
                        "labelMetadata": metadata,
                        "labelImage": base64.b64encode(label).decode(),
                    },
                )
            boundary = "lbl-boundary"
            content = (
                f"--{boundary}\r\nContent-Type: application/json\r\n\r\n{json.dumps(metadata)}\r\n"
                f"--{boundary}\r\nContent-Type: application/pdf\r\n"
                f"Content-Transfer-Encoding: base64\r\n\r\n"
                f"{base64.b64encode(label).decode()}\r\n--{boundary}--\r\n"
            ).encode()
            return httpx.Response(
                200,
                content=content,
                headers={"content-type": f'multipart/mixed; boundary="{boundary}"'},
            )
        if path.startswith("/labels/v3/label/"):
            assert request.method == "DELETE"
            assert request.headers["X-Payment-Authorization-Token"] == "pay-token"
            self.deleted.append(path.rsplit("/", 1)[1])
            return httpx.Response(200, json={"trackingNumber": TRACKING, "status": "CANCELED"})
        if path == f"/tracking/v3/tracking/{TRACKING}":
            assert request.url.params["expand"] == "DETAIL"
            events = [  # newest first
                ("01", "Delivered, Parcel Locker", "2026-12-04T13:05:00Z", "SACRAMENTO"),
                ("OF", "Out for Delivery", "2026-12-04T08:10:00Z", "SACRAMENTO"),
                (
                    "T1",
                    "Departed USPS Regional Facility",
                    "2026-12-03T22:00:00Z",
                    "WEST SACRAMENTO",
                ),
                ("03", "USPS in possession of item", "2026-12-03T17:30:00Z", "OAKLAND"),
                (
                    "GX",
                    "Shipping Label Created, USPS Awaiting Item",
                    "2026-12-03T09:00:00Z",
                    "OAKLAND",
                ),
            ]
            return httpx.Response(
                200,
                json={
                    "trackingNumber": TRACKING,
                    "trackingEvents": [
                        {
                            "eventCode": c,
                            "eventType": t,
                            "GMTTimestamp": ts,
                            "eventCity": city,
                            "eventState": "CA",
                        }
                        for c, t, ts, city in events
                    ],
                },
            )
        if path.startswith("/tracking/v3/tracking/"):
            return httpx.Response(
                404,
                json={
                    "apiVersion": "v3",
                    "error": {
                        "code": "404",
                        "message": "Not found",
                        "errors": [{"status": "404", "detail": "Tracking number not found."}],
                    },
                },
            )
        return httpx.Response(500)


def adapter(fake: FakeUsps, secret: str = "secret") -> UspsAdapter:
    usps._tokens.clear()
    usps._payment_tokens.clear()
    return UspsAdapter(
        account_number="1000405525",
        client_id="cid",
        client_secret=secret,
        crid="56982563",
        mid="903110981",
        environment="sandbox",
        http=httpx.AsyncClient(transport=httpx.MockTransport(fake.handler)),
    )


async def test_rates_give_one_quote_per_mail_class():
    quotes = await adapter(FakeUsps()).rate(REQUEST)
    by_class = {q.service_code.split("|")[0]: q for q in quotes}
    ground = by_class["USPS_GROUND_ADVANTAGE"]
    assert ground.amount == Decimal("9.85") and ground.service_code == GROUND
    assert ground.service == "USPS Ground Advantage" and ground.transit_days == 3
    assert by_class["PRIORITY_MAIL"].transit_days == 2 and len(quotes) == 2


async def test_international_routes_get_no_usps_quotes():
    abroad = RateRequest(
        origin=REQUEST.origin,
        destination=Address(city="Toronto", region="ON", postal_code="M5V 2T6", country="CA"),
        parcels=REQUEST.parcels,
    )
    assert await adapter(FakeUsps()).rate(abroad) == []


@pytest.mark.parametrize("multipart", [False, True])
async def test_label_from_json_or_multipart_response(multipart):
    fake = FakeUsps(multipart=multipart)
    label = await adapter(fake).purchase_label(GROUND, REQUEST, "PDF")
    assert label.tracking_number == TRACKING and label.label_bytes.startswith(b"%PDF")
    assert label.amount == Decimal("9.85")
    await adapter(fake).purchase_label(GROUND, REQUEST, "PDF")
    assert fake.payment_calls == 2  # cache cleared per adapter() in this test helper


async def test_payment_token_is_reused():
    fake = FakeUsps()
    a = adapter(fake)
    await a.purchase_label(GROUND, REQUEST, "ZPL")
    await a.void_label(TRACKING)
    assert fake.payment_calls == 1 and fake.deleted == [TRACKING]


async def test_verify_checks_keys_and_payment_account():
    fake = FakeUsps()
    await adapter(fake).verify()
    assert fake.payment_calls == 1
    with pytest.raises(CarrierError) as exc:
        await adapter(fake, secret="wrong").verify()
    assert "Bad client" in exc.value.message


async def test_tracking_is_oldest_first_and_normalized():
    events = await adapter(FakeUsps()).track(TRACKING)
    assert [normalize_status("usps", e.carrier_code) for e in events] == [
        TrackingStatus.LABEL_CREATED,
        TrackingStatus.PICKED_UP,
        TrackingStatus.IN_TRANSIT,  # "T1" is not a code we list; derived from "Departed"
        TrackingStatus.OUT_FOR_DELIVERY,
        TrackingStatus.DELIVERED,
    ]
    assert events[-1].city == "Sacramento"


async def test_usps_errors_are_readable():
    with pytest.raises(CarrierError) as exc:
        await adapter(FakeUsps()).track("9400000000000000000001")
    assert "Tracking number not found" in exc.value.message and not exc.value.retryable
