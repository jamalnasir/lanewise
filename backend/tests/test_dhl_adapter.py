"""DHL Express (MyDHL API) adapter against a fake DHL server (httpx.MockTransport)."""

import base64
import json
from decimal import Decimal

import httpx
import pytest

from app.modules.carrier_gateway.adapters.dhl import DhlExpressAdapter
from app.modules.carrier_gateway.base import Address, CarrierError, Parcel, RateRequest
from app.modules.carrier_gateway.customs import needs_customs
from app.modules.tracking.normalize import TrackingStatus, normalize_status

BASIC = "Basic " + base64.b64encode(b"dhl-key:dhl-secret").decode()
TRACKING = "1234567890"
BERLIN = Address(
    name="Lager Berlin",
    line1="Torstrasse 1",
    city="Berlin",
    region="",
    postal_code="10119",
    country="DE",
    phone="+49 30 1234567",
)
PARIS = Address(
    name="Claire Martin",
    company="Atelier Martin",
    line1="12 Rue de Rivoli",
    city="Paris",
    region="",
    postal_code="75001",
    country="FR",
)
REQUEST = RateRequest(
    origin=BERLIN,
    destination=PARIS,
    parcels=(Parcel(weight_lb=4.4, length_in=12, width_in=10, height_in=6),),
    reference="SL-40001",
)


class FakeDhl:
    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path.removeprefix("/mydhlapi/test")
        if request.headers["authorization"] != BASIC:
            return httpx.Response(
                401,
                json={"title": "Unauthorized", "detail": "Invalid credentials", "status": "401"},
            )
        assert len(request.headers["Message-Reference"]) == 32
        if path == "/address-validate":
            return httpx.Response(200, json={"address": []})
        if path == "/rates":
            body = json.loads(request.content)
            assert body["accounts"] == [{"typeCode": "shipper", "number": "960000000"}]
            assert body["isCustomsDeclarable"] is False  # DE -> FR stays inside the EU
            assert body["customerDetails"]["receiverDetails"]["countryCode"] == "FR"
            assert body["packages"][0]["dimensions"]["length"] == 12
            assert " GMT+00:00" in body["plannedShippingDateAndTime"]
            return httpx.Response(
                200,
                json={
                    "products": [
                        {
                            "productName": "EXPRESS WORLDWIDE EU",
                            "productCode": "U",
                            "totalPrice": [
                                {"currencyType": "BILLC", "priceCurrency": "EUR", "price": 48.3},
                                {"currencyType": "PULCL", "priceCurrency": "EUR", "price": 48.3},
                            ],
                            "deliveryCapabilities": {"totalTransitDays": "1"},
                        },
                        {
                            "productName": "EXPRESS 12:00",
                            "productCode": "T",
                            "totalPrice": [
                                {"currencyType": "BILLC", "priceCurrency": "EUR", "price": 0}
                            ],
                        },
                    ]
                },
            )
        if path == "/shipments":
            body = json.loads(request.content)
            assert body["productCode"] == "U" and body["pickup"] == {"isRequested": False}
            assert body["content"]["isCustomsDeclarable"] is False
            receiver = body["customerDetails"]["receiverDetails"]
            assert receiver["postalAddress"]["addressLine1"] == "12 Rue de Rivoli"
            assert receiver["contactInformation"]["companyName"] == "Atelier Martin"
            assert body["content"]["packages"][0]["customerReferences"][0]["value"] == "SL-40001"
            fmt = body["outputImageProperties"]["encodingFormat"]
            label = b"%PDF-1.4 dhl" if fmt == "pdf" else b"^XA^FDdhl^XZ"
            return httpx.Response(
                201,
                json={
                    "shipmentTrackingNumber": TRACKING,
                    "packages": [{"referenceNumber": 1, "trackingNumber": "JD014600003456789012"}],
                    "documents": [
                        {
                            "imageFormat": fmt.upper(),
                            "typeCode": "label",
                            "content": base64.b64encode(label).decode(),
                        }
                    ],
                    "shipmentCharges": [
                        {"currencyType": "BILLC", "priceCurrency": "EUR", "price": 48.3}
                    ],
                },
            )
        if path == f"/shipments/{TRACKING}/tracking":
            assert request.url.params["trackingView"] == "all-checkpoints"
            return httpx.Response(
                200,
                json={
                    "shipments": [
                        {
                            "shipmentTrackingNumber": TRACKING,
                            "events": [
                                {
                                    "date": "2026-12-02",
                                    "time": "17:40:00",
                                    "GMTOffset": "+01:00",
                                    "typeCode": "PU",
                                    "description": "Shipment picked up",
                                    "serviceArea": [
                                        {"code": "BER", "description": "Berlin - Germany"}
                                    ],
                                },
                                {
                                    "date": "2026-12-03",
                                    "time": "08:05:00",
                                    "GMTOffset": "+01:00",
                                    "typeCode": "WC",
                                    "description": "With delivery courier",
                                    "serviceArea": [
                                        {"code": "PAR", "description": "Paris - France"}
                                    ],
                                },
                                {
                                    "date": "2026-12-03",
                                    "time": "11:30:00",
                                    "GMTOffset": "+01:00",
                                    "typeCode": "OK",
                                    "description": "Delivered",
                                    "serviceArea": [
                                        {"code": "PAR", "description": "Paris - France"}
                                    ],
                                },
                            ],
                        }
                    ]
                },
            )
        return httpx.Response(
            404,
            json={
                "title": "Not Found",
                "detail": "Shipment not found",
                "status": "404",
                "additionalDetails": ["Check the waybill number"],
            },
        )


def adapter(fake: FakeDhl, secret: str = "dhl-secret") -> DhlExpressAdapter:
    return DhlExpressAdapter(
        account_number="960000000",
        client_id="dhl-key",
        client_secret=secret,
        environment="sandbox",
        http=httpx.AsyncClient(transport=httpx.MockTransport(fake.handler)),
    )


async def test_rates_use_billed_price_and_skip_zero_prices():
    quotes = await adapter(FakeDhl()).rate(REQUEST)
    assert len(quotes) == 1
    q = quotes[0]
    assert (q.service_code, q.amount, q.currency, q.transit_days) == (
        "U",
        Decimal("48.3"),
        "EUR",
        1,
    )
    assert q.service == "DHL Express Worldwide (EU)"


@pytest.mark.parametrize(("fmt", "start"), [("PDF", b"%PDF"), ("ZPL", b"^XA")])
async def test_label(fmt, start):
    label = await adapter(FakeDhl()).purchase_label("U", REQUEST, fmt)
    assert label.tracking_number == TRACKING and label.label_bytes.startswith(start)
    assert label.amount == Decimal("48.3") and label.currency == "EUR"


async def test_routes_needing_customs_are_refused_before_calling_dhl():
    fake = FakeDhl()
    us = Address(city="New York", region="NY", postal_code="10001", line1="1 Main St")
    assert needs_customs(BERLIN, us) and not needs_customs(BERLIN, PARIS)
    with pytest.raises(CarrierError) as exc:
        await adapter(fake).purchase_label(
            "P", RateRequest(origin=BERLIN, destination=us, parcels=REQUEST.parcels)
        )
    assert "customs" in exc.value.message and fake.requests == []


async def test_void_makes_no_call():
    fake = FakeDhl()
    await adapter(fake).void_label(TRACKING)
    assert fake.requests == []


async def test_verify_rejects_bad_keys():
    await adapter(FakeDhl()).verify()
    with pytest.raises(CarrierError) as exc:
        await adapter(FakeDhl(), secret="wrong").verify()
    assert "Invalid credentials" in exc.value.message


async def test_tracking_is_normalized_with_utc_times():
    events = await adapter(FakeDhl()).track(TRACKING)
    assert [normalize_status("dhl", e.carrier_code) for e in events] == [
        TrackingStatus.PICKED_UP,
        TrackingStatus.OUT_FOR_DELIVERY,
        TrackingStatus.DELIVERED,
    ]
    assert events[0].city == "Berlin" and events[0].occurred_at.hour == 16


async def test_dhl_errors_are_readable():
    with pytest.raises(CarrierError) as exc:
        await adapter(FakeDhl()).track("0000000000")
    assert "Shipment not found" in exc.value.message and "waybill" in exc.value.message
