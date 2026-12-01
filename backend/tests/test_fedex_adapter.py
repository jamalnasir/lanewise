"""FedEx adapter against a fake FedEx server (httpx.MockTransport). Checks the requests we
send and how responses are parsed."""

import base64
import json
from decimal import Decimal
from urllib.parse import parse_qs

import httpx
import pytest

from app.modules.carrier_gateway.adapters import fedex
from app.modules.carrier_gateway.adapters.fedex import FedexAdapter
from app.modules.carrier_gateway.base import Address, CarrierError, Parcel, RateRequest
from app.modules.tracking.normalize import TrackingStatus, normalize_status

ACCOUNT = "740561073"
TRACKING = "794953535000"
REQUEST = RateRequest(
    origin=Address(
        name="Oakland DC",
        line1="1450 Maritime St",
        city="Oakland",
        region="CA",
        postal_code="94607",
        phone="(510) 555-0199",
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
    parcels=(Parcel(weight_lb=12, length_in=16, width_in=12.2, height_in=10),),
    reference="SL-40001",
)


def scan(event_type: str, description: str, when: str, city: str = "") -> dict:
    return {
        "date": when,
        "eventType": event_type,
        "eventDescription": description,
        "scanLocation": {"city": city, "stateOrProvinceCode": "CA" if city else ""},
    }


class FakeFedex:
    def __init__(self) -> None:
        self.token_clients: list[str] = []
        self.expire_next_call = False
        self.cancelled = True

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/oauth/token":
            form = parse_qs(request.content.decode())
            assert form["grant_type"] == ["client_credentials"]
            client_id = form["client_id"][0]
            if form["client_secret"][0] == "wrong":
                return httpx.Response(
                    401,
                    json={
                        "transactionId": "t",
                        "errors": [
                            {
                                "code": "NOT.AUTHORIZED.ERROR",
                                "message": "The given client credentials were not valid.",
                            }
                        ],
                    },
                )
            self.token_clients.append(client_id)
            return httpx.Response(
                200,
                json={
                    "access_token": f"{client_id}-tok{len(self.token_clients)}",
                    "token_type": "bearer",
                    "expires_in": 3599,
                    "scope": "CXS",
                },
            )
        if self.expire_next_call:
            self.expire_next_call = False
            return httpx.Response(
                401, json={"errors": [{"code": "NOT.AUTHORIZED.ERROR", "message": "Expired"}]}
            )
        assert request.headers["X-locale"] == "en_US"
        assert len(request.headers["x-customer-transaction-id"]) == 32
        token = request.headers["authorization"].removeprefix("Bearer ")
        body = json.loads(request.content)

        if path == "/rate/v1/rates/quotes":
            assert token.startswith("client-")
            assert body["accountNumber"] == {"value": ACCOUNT}
            shipment = body["requestedShipment"]
            assert shipment["recipient"]["address"]["postalCode"] == "95814"
            assert shipment["recipient"]["address"]["streetLines"] == ["500 J St"]
            assert shipment["rateRequestType"] == ["ACCOUNT", "LIST"]
            package = shipment["requestedPackageLineItems"][0]
            assert package["weight"] == {"units": "LB", "value": 12.0}
            assert package["dimensions"] == {"length": 16, "width": 13, "height": 10, "units": "IN"}
            return httpx.Response(
                200,
                json={
                    "transactionId": "t",
                    "output": {
                        "rateReplyDetails": [
                            {
                                "serviceType": "FEDEX_GROUND",
                                "serviceName": "FedEx Ground®",
                                "operationalDetail": {"transitTime": "TWO_DAYS"},
                                "ratedShipmentDetails": [
                                    {"rateType": "LIST", "totalNetCharge": 21.4, "currency": "USD"},
                                    {
                                        "rateType": "ACCOUNT",
                                        "totalNetCharge": 16.85,
                                        "currency": "USD",
                                    },
                                ],
                            },
                            {
                                "serviceType": "PRIORITY_OVERNIGHT",
                                "serviceName": "FedEx Priority Overnight®",
                                "ratedShipmentDetails": [
                                    {"rateType": "LIST", "totalNetCharge": 74.1, "currency": "USD"}
                                ],
                            },
                        ]
                    },
                },
            )
        if path == "/ship/v1/shipments":
            shipment = body["requestedShipment"]
            assert body["labelResponseOptions"] == "LABEL"
            assert shipment["serviceType"] == "FEDEX_GROUND"
            assert shipment["shippingChargesPayment"] == {"paymentType": "SENDER"}
            assert shipment["recipients"][0]["contact"]["phoneNumber"] == "9165550100"
            assert shipment["recipients"][0]["contact"]["companyName"] == "Harborline Retail"
            assert "recipient" not in shipment
            assert len(shipment["shipDatestamp"]) == 10
            spec = shipment["labelSpecification"]
            assert spec["labelStockType"] == "STOCK_4X6"
            label = b"%PDF-1.4 fedex" if spec["imageType"] == "PDF" else b"^XA^FDfedex^XZ"
            return httpx.Response(
                200,
                json={
                    "output": {
                        "transactionShipments": [
                            {
                                "masterTrackingNumber": TRACKING,
                                "serviceType": "FEDEX_GROUND",
                                "pieceResponses": [
                                    {
                                        "trackingNumber": TRACKING,
                                        "netChargeAmount": 16.85,
                                        "packageDocuments": [
                                            {
                                                "contentType": "LABEL",
                                                "docType": spec["imageType"],
                                                "encodedLabel": base64.b64encode(label).decode(),
                                            }
                                        ],
                                    }
                                ],
                                "completedShipmentDetail": {
                                    "shipmentRating": {
                                        "shipmentRateDetails": [
                                            {"totalNetCharge": 16.85, "currency": "USD"}
                                        ]
                                    }
                                },
                            }
                        ]
                    }
                },
            )
        if path == "/ship/v1/shipments/cancel":
            assert request.method == "PUT"
            assert body == {
                "accountNumber": {"value": ACCOUNT},
                "trackingNumber": TRACKING,
                "deletionControl": "DELETE_ALL_PACKAGES",
            }
            output: dict = {"cancelledShipment": self.cancelled}
            if not self.cancelled:
                output["alerts"] = [{"code": "x", "message": "Shipment already picked up"}]
            return httpx.Response(200, json={"output": output})
        if path == "/track/v1/trackingnumbers":
            assert token.startswith("track-"), "tracking uses the Track API key when given"
            number = body["trackingInfo"][0]["trackingNumberInfo"]["trackingNumber"]
            if number != TRACKING:
                return httpx.Response(
                    200,
                    json={
                        "output": {
                            "completeTrackResults": [
                                {
                                    "trackingNumber": number,
                                    "trackResults": [
                                        {
                                            "error": {
                                                "code": "TRACKING.TRACKINGNUMBER.NOTFOUND",
                                                "message": "Tracking number cannot be found.",
                                            }
                                        }
                                    ],
                                }
                            ]
                        }
                    },
                )
            return httpx.Response(
                200,
                json={
                    "output": {
                        "completeTrackResults": [
                            {
                                "trackingNumber": TRACKING,
                                "trackResults": [
                                    {
                                        "scanEvents": [  # newest first
                                            scan(
                                                "DL",
                                                "Delivered",
                                                "2026-12-03T14:20:00-08:00",
                                                "SACRAMENTO",
                                            ),
                                            scan(
                                                "OD",
                                                "On FedEx vehicle for delivery",
                                                "2026-12-03T08:15:00-08:00",
                                                "SACRAMENTO",
                                            ),
                                            scan(
                                                "PU",
                                                "Picked up",
                                                "2026-12-02T16:40:00-08:00",
                                                "OAKLAND",
                                            ),
                                            scan(
                                                "OC",
                                                "Shipment information sent to FedEx",
                                                "2026-12-02T09:10:00-08:00",
                                            ),
                                        ]
                                    }
                                ],
                            }
                        ]
                    }
                },
            )
        return httpx.Response(500)


@pytest.fixture
def fake():
    fedex._tokens.clear()
    return FakeFedex()


def adapter(fake: FakeFedex, secret: str = "secret") -> FedexAdapter:
    return FedexAdapter(
        account_number=ACCOUNT,
        client_id="client-id",
        client_secret=secret,
        track_client_id="track-id",
        track_client_secret="track-secret",
        environment="sandbox",
        http=httpx.AsyncClient(transport=httpx.MockTransport(fake.handler)),
    )


async def test_rates_prefer_account_price_and_read_transit_time(fake):
    quotes = await adapter(fake).rate(REQUEST)
    ground = next(q for q in quotes if q.service_code == "FEDEX_GROUND")
    assert ground.service == "FedEx Ground" and ground.amount == Decimal("16.85")
    assert ground.transit_days == 2
    overnight = next(q for q in quotes if q.service_code == "PRIORITY_OVERNIGHT")
    assert overnight.amount == Decimal("74.1") and overnight.transit_days is None


async def test_token_is_reused_and_refreshed_once_on_401(fake):
    a = adapter(fake)
    await a.rate(REQUEST)
    await a.rate(REQUEST)
    assert fake.token_clients == ["client-id"]
    fake.expire_next_call = True
    await a.rate(REQUEST)
    assert fake.token_clients == ["client-id", "client-id"]


async def test_verify_checks_both_key_pairs(fake):
    await adapter(fake).verify()
    assert fake.token_clients == ["client-id", "track-id"]
    with pytest.raises(CarrierError) as exc:
        await adapter(fake, secret="wrong").verify()
    assert "not valid" in exc.value.message and not exc.value.retryable


@pytest.mark.parametrize(("fmt", "start"), [("PDF", b"%PDF"), ("ZPL", b"^XA")])
async def test_label_comes_back_in_the_requested_format(fake, fmt, start):
    label = await adapter(fake).purchase_label("FEDEX_GROUND", REQUEST, fmt)
    assert label.tracking_number == TRACKING and label.carrier_shipment_id == TRACKING
    assert label.label_format == fmt and label.label_bytes.startswith(start)
    assert label.amount == Decimal("16.85") and label.currency == "USD"


async def test_void_reports_refusals(fake):
    a = adapter(fake)
    await a.void_label(TRACKING)
    fake.cancelled = False
    with pytest.raises(CarrierError) as exc:
        await a.void_label(TRACKING)
    assert "already picked up" in exc.value.message


async def test_tracking_is_oldest_first_and_normalized(fake):
    events = await adapter(fake).track(TRACKING)
    assert [normalize_status("fedex", e.carrier_code) for e in events] == [
        TrackingStatus.LABEL_CREATED,
        TrackingStatus.PICKED_UP,
        TrackingStatus.OUT_FOR_DELIVERY,
        TrackingStatus.DELIVERED,
    ]
    assert events[-1].city == "Sacramento" and events[-1].occurred_at.tzinfo is not None
    assert events[-1].occurred_at.hour == 22  # 14:20 Pacific in UTC


async def test_unknown_tracking_number_is_a_readable_error(fake):
    with pytest.raises(CarrierError) as exc:
        await adapter(fake).track("000000000000")
    assert "cannot be found" in exc.value.message
