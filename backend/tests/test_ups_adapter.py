"""UPS adapter against a fake UPS server (httpx.MockTransport), with responses shaped like
UPS's published OpenAPI specs. Checks the requests we send and how responses are parsed."""

import base64
import io
import json
from decimal import Decimal

import httpx
import pytest
from PIL import Image

from app.modules.carrier_gateway.adapters import ups
from app.modules.carrier_gateway.adapters.ups import UpsAdapter
from app.modules.carrier_gateway.base import Address, CarrierError, Parcel, RateRequest
from app.modules.tracking.normalize import TrackingStatus, normalize_status

HOST = "https://wwwcie.ups.com"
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
        postal_code="95814",
        phone="(916) 555-0100",
    ),
    parcels=(Parcel(weight_lb=12, length_in=16, width_in=12, height_in=10),),
    reference="SL-40001",
)


def landscape_gif() -> str:
    buf = io.BytesIO()
    Image.new("L", (1400, 800), 255).save(buf, format="GIF")
    return base64.b64encode(buf.getvalue()).decode()


class FakeUps:
    def __init__(self) -> None:
        self.calls: list[httpx.Request] = []
        self.token_calls = 0
        self.expire_next_call = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        path = request.url.path
        if path == "/security/v1/oauth/token":
            self.token_calls += 1
            assert request.headers["authorization"].startswith("Basic ")
            assert request.headers["x-merchant-id"] == "A1B2C3"
            assert b"grant_type=client_credentials" in request.content
            return httpx.Response(
                200, json={"access_token": f"tok{self.token_calls}", "expires_in": "14399"}
            )
        if self.expire_next_call:
            self.expire_next_call = False
            return httpx.Response(
                401, json={"response": {"errors": [{"code": "250002", "message": "Invalid token"}]}}
            )
        assert request.headers["authorization"].startswith("Bearer tok")
        assert (
            request.headers["transactionSrc"] == "lanewise"
            and len(request.headers["transId"]) == 32
        )
        if path == "/api/rating/v2409/Shop":
            body = json.loads(request.content)["RateRequest"]["Shipment"]
            assert body["Shipper"]["ShipperNumber"] == "A1B2C3"
            assert body["ShipTo"]["Address"]["PostalCode"] == "95814"
            assert body["Package"][0]["PackagingType"]["Code"] == "02"
            assert body["Package"][0]["Dimensions"]["Length"] == "16"
            return httpx.Response(
                200,
                json={
                    "RateResponse": {
                        "Response": {"ResponseStatus": {"Code": "1"}},
                        "RatedShipment": [
                            {
                                "Service": {"Code": "03"},
                                "TotalCharges": {"CurrencyCode": "USD", "MonetaryValue": "18.40"},
                                "NegotiatedRateCharges": {
                                    "TotalCharge": {"CurrencyCode": "USD", "MonetaryValue": "14.95"}
                                },
                                "GuaranteedDelivery": {"BusinessDaysInTransit": "1"},
                            },
                            {
                                "Service": {"Code": "01"},
                                "TotalCharges": {"CurrencyCode": "USD", "MonetaryValue": "61.20"},
                            },
                        ],
                    }
                },
            )
        if path == "/api/shipments/v2409/ship":
            body = json.loads(request.content)["ShipmentRequest"]
            assert body["Shipment"]["Service"]["Code"] == "03"
            assert body["Shipment"]["Package"][0]["Packaging"]["Code"] == "02"
            assert (
                body["Shipment"]["PaymentInformation"]["ShipmentCharge"]["BillShipper"][
                    "AccountNumber"
                ]
                == "A1B2C3"
            )
            fmt = body["LabelSpecification"]["LabelImageFormat"]["Code"]
            image = landscape_gif() if fmt == "GIF" else base64.b64encode(b"^XA^XZ").decode()
            return httpx.Response(
                200,
                json={
                    "ShipmentResponse": {
                        "Response": {"ResponseStatus": {"Code": "1"}},
                        "ShipmentResults": {
                            "ShipmentIdentificationNumber": "1ZA1B2C30300000001",
                            "ShipmentCharges": {
                                "TotalCharges": {"CurrencyCode": "USD", "MonetaryValue": "18.40"}
                            },
                            "NegotiatedRateCharges": {
                                "TotalCharge": {"CurrencyCode": "USD", "MonetaryValue": "14.95"}
                            },
                            "BillingWeight": {"Weight": "12.0"},
                            "PackageResults": [
                                {
                                    "TrackingNumber": "1ZA1B2C30300000001",
                                    "ShippingLabel": {
                                        "ImageFormat": {"Code": fmt},
                                        "GraphicImage": image,
                                    },
                                }
                            ],
                        },
                    }
                },
            )
        if path == "/api/shipments/v2409/void/cancel/1ZA1B2C30300000001":
            assert request.method == "DELETE"
            return httpx.Response(
                200, json={"VoidShipmentResponse": {"SummaryResult": {"Status": {"Code": "1"}}}}
            )
        if path == "/api/track/v1/details/1ZA1B2C30300000001":
            return httpx.Response(
                200,
                json={
                    "trackResponse": {
                        "shipment": [
                            {
                                "package": [
                                    {
                                        "trackingNumber": "1ZA1B2C30300000001",
                                        "activity": [  # newest first, as UPS returns them
                                            {
                                                "status": {
                                                    "type": "D",
                                                    "code": "KB",
                                                    "description": "DELIVERED",
                                                },
                                                "location": {
                                                    "address": {
                                                        "city": "SACRAMENTO",
                                                        "stateProvince": "CA",
                                                    }
                                                },
                                                "date": "20261203",
                                                "time": "142000",
                                            },
                                            {
                                                "status": {
                                                    "type": "I",
                                                    "code": "OT",
                                                    "description": "Out For Delivery Today",
                                                },
                                                "location": {
                                                    "address": {
                                                        "city": "SACRAMENTO",
                                                        "stateProvince": "CA",
                                                    }
                                                },
                                                "date": "20261203",
                                                "time": "081500",
                                            },
                                            {
                                                "status": {
                                                    "type": "M",
                                                    "code": "MP",
                                                    "description": "Shipper created a label",
                                                },
                                                "date": "20261202",
                                                "time": "091000",
                                            },
                                        ],
                                    }
                                ]
                            }
                        ]
                    }
                },
            )
        if path.startswith("/api/track/v1/details/"):
            return httpx.Response(
                404,
                json={
                    "response": {
                        "errors": [{"code": "151044", "message": "Tracking number not found"}]
                    }
                },
            )
        return httpx.Response(500)


@pytest.fixture
def fake():
    ups._tokens.clear()
    return FakeUps()


def adapter(fake: FakeUps) -> UpsAdapter:
    return UpsAdapter(
        account_number="A1B2C3",
        client_id="client",
        client_secret="secret",
        environment="sandbox",
        http=httpx.AsyncClient(transport=httpx.MockTransport(fake.handler)),
    )


async def test_rates_prefer_negotiated_price(fake):
    quotes = await adapter(fake).rate(REQUEST)
    ground = next(q for q in quotes if q.service_code == "03")
    assert (
        ground.service == "UPS Ground"
        and ground.amount == Decimal("14.95")
        and ground.transit_days == 1
    )
    air = next(q for q in quotes if q.service_code == "01")
    assert air.amount == Decimal("61.20") and air.transit_days is None


async def test_token_is_reused_and_refreshed_once_on_401(fake):
    a = adapter(fake)
    await a.rate(REQUEST)
    await a.rate(REQUEST)
    assert fake.token_calls == 1
    fake.expire_next_call = True
    await a.rate(REQUEST)
    assert fake.token_calls == 2


async def test_label_gif_becomes_4x6_pdf(fake):
    label = await adapter(fake).purchase_label("03", REQUEST, "PDF")
    assert label.tracking_number == "1ZA1B2C30300000001"
    assert label.carrier_shipment_id == "1ZA1B2C30300000001"
    assert label.amount == Decimal("14.95") and label.label_format == "PDF"
    assert label.label_bytes.startswith(b"%PDF")


async def test_zpl_label_is_passed_through(fake):
    label = await adapter(fake).purchase_label("03", REQUEST, "ZPL")
    assert label.label_format == "ZPL" and label.label_bytes == b"^XA^XZ"


async def test_void_and_track(fake):
    a = adapter(fake)
    await a.void_label("1za1b2c30300000001")  # upper-cased as UPS requires
    events = await a.track("1ZA1B2C30300000001")
    assert [normalize_status("ups", e.carrier_code) for e in events] == [
        TrackingStatus.LABEL_CREATED,
        TrackingStatus.OUT_FOR_DELIVERY,
        TrackingStatus.DELIVERED,
    ]  # oldest first
    assert events[-1].city == "Sacramento" and events[-1].description == "Delivered"


async def test_ups_errors_are_readable(fake):
    with pytest.raises(CarrierError) as exc:
        await adapter(fake).track("1ZNOTREAL000000000")
    assert "Tracking number not found" in exc.value.message and not exc.value.retryable
