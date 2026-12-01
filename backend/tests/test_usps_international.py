"""USPS international prices and labels against a fake USPS server."""

import base64
import json
from datetime import date
from decimal import Decimal

import httpx
import pytest

from app.modules.carrier_gateway.adapters import usps
from app.modules.carrier_gateway.adapters.usps import UspsAdapter
from app.modules.carrier_gateway.base import (
    Address,
    CarrierError,
    Customs,
    CustomsItem,
    Parcel,
    RateRequest,
)

TRACKING = "LZ123456789US"
CUSTOMS = Customs(
    contents_type="sample",
    incoterm="DAP",
    currency="USD",
    invoice_number="SL-40060",
    invoice_date=date(2026, 12, 2),
    items=(
        CustomsItem(
            "Men's cotton t-shirts, assorted sizes", 3, Decimal("12.50"), 0.4, "US", "61091000"
        ),
    ),
)


def request(weight: float = 2.5, customs: Customs | None = CUSTOMS, origin: str = "US"):
    return RateRequest(
        origin=Address(
            name="Oakland DC",
            line1="1450 Maritime St",
            city="Oakland",
            region="CA",
            postal_code="94607",
            country=origin,
        ),
        destination=Address(
            name="Maya Chen",
            company="Chen Trading",
            line1="200 Front St W",
            city="Toronto",
            region="ON",
            postal_code="M5V 3K2",
            country="CA",
            phone="+1 416 555 0100",
        ),
        parcels=(Parcel(weight_lb=weight, length_in=10, width_in=8, height_in=4),),
        reference="SL-40060",
        customs=customs,
    )


class FakeUsps:
    def __init__(self) -> None:
        self.price_classes: list[str] = []
        self.label_body: dict | None = None
        self.deleted: list[str] = []

    def handler(self, req: httpx.Request) -> httpx.Response:
        path = req.url.path
        if path == "/oauth2/v3/token":
            return httpx.Response(200, json={"access_token": "tok", "expires_in": 3600})
        if path == "/payments/v3/payment-authorization":
            return httpx.Response(200, json={"paymentAuthorizationToken": "pay"})
        if path == "/international-prices/v3/total-rates/search":
            body = json.loads(req.content)
            assert body["destinationCountryCode"] == "CA" and body["foreignPostalCode"] == "M5V 3K2"
            assert body["accountType"] == "EPS" and body["itemValue"] == 37.5
            self.price_classes.append(body["mailClass"])
            if body["mailClass"] == "PRIORITY_MAIL_EXPRESS_INTERNATIONAL":
                return httpx.Response(200, json={"rateOptions": []})  # not offered
            price = 41.95 if body["mailClass"] == "PRIORITY_MAIL_INTERNATIONAL" else 18.2
            return httpx.Response(
                200,
                json={
                    "totalBasePrice": price,
                    "rateOptions": [
                        {
                            "totalPrice": price,
                            "commitment": {"name": "6 Days"},
                            "rates": [
                                {"rateIndicator": "SP", "processingCategory": "NON_MACHINABLE"}
                            ],
                        }
                    ],
                },
            )
        if path == "/international-labels/v3/international-label":
            assert req.headers["X-Payment-Authorization-Token"] == "pay"
            self.label_body = json.loads(req.content)
            return httpx.Response(
                200,
                json={
                    "labelMetadata": {"trackingNumber": TRACKING, "postage": 18.2},
                    "labelImage": base64.b64encode(b"%PDF-1.7 intl").decode(),
                },
            )
        if path == f"/international-labels/v3/international-label/{TRACKING}":
            assert req.method == "DELETE"
            self.deleted.append(TRACKING)
            return httpx.Response(200, json={"status": "CANCELED"})
        return httpx.Response(500)


@pytest.fixture
def fake():
    usps._tokens.clear()
    usps._payment_tokens.clear()
    return FakeUsps()


def adapter(fake: FakeUsps) -> UspsAdapter:
    return UspsAdapter(
        account_number="1000405525",
        client_id="c",
        client_secret="s",
        crid="56982563",
        mid="903110981",
        http=httpx.AsyncClient(transport=httpx.MockTransport(fake.handler)),
    )


async def test_international_prices_per_mail_class(fake):
    quotes = await adapter(fake).rate(request())
    by_class = {q.service_code.split("|")[0]: q for q in quotes}
    assert set(by_class) == {
        "PRIORITY_MAIL_INTERNATIONAL",
        "FIRST-CLASS_PACKAGE_INTERNATIONAL_SERVICE",
    }
    first_class = by_class["FIRST-CLASS_PACKAGE_INTERNATIONAL_SERVICE"]
    assert first_class.amount == Decimal("18.2") and first_class.transit_days == 6
    assert first_class.service == "USPS First-Class Package International"


async def test_first_class_international_is_skipped_over_4_lb(fake):
    await adapter(fake).rate(request(weight=6))
    assert "FIRST-CLASS_PACKAGE_INTERNATIONAL_SERVICE" not in fake.price_classes


async def test_usps_only_ships_from_the_us(fake):
    assert await adapter(fake).rate(request(origin="CA")) == []


async def test_international_label_sends_customs_form_and_voids(fake):
    a = adapter(fake)
    label = await a.purchase_label(
        "FIRST-CLASS_PACKAGE_INTERNATIONAL_SERVICE|SP|NON_MACHINABLE", request(), "PDF"
    )
    assert label.tracking_number == TRACKING and label.label_bytes.startswith(b"%PDF")
    assert label.amount == Decimal("18.2") and label.carrier_shipment_id == f"INTL:{TRACKING}"
    body = fake.label_body
    assert body["toAddress"]["countryISOAlpha2Code"] == "CA"
    assert body["toAddress"]["province"] == "ON" and body["toAddress"]["postalCode"] == "M5V 3K2"
    assert body["senderAddress"] == body["fromAddress"]
    assert body["packageDescription"]["packageOptions"] == {"packageValue": 37.5}
    form = body["customsForm"]
    assert form["customsContentType"] == "COMMERCIAL_SAMPLE"
    assert form["AESITN"] == "NOEEI 30.37(a)"
    item = form["contents"][0]
    assert item["itemDescription"] == "Men's cotton t-shirts, assorted sizes"[:30]
    assert item["countryofOrigin"] == "US" and item["HSTariffNumber"] == "61091000"
    assert item["itemTotalValue"] == 37.5 and item["itemTotalWeight"] == 1.2
    await a.void_label(label.carrier_shipment_id)
    assert fake.deleted == [TRACKING]


async def test_high_value_goods_need_an_itn(fake):
    pricey = Customs(
        contents_type="merchandise",
        incoterm="DAP",
        currency="USD",
        invoice_number="X",
        invoice_date=date(2026, 12, 2),
        items=(CustomsItem("Laptop computers", 3, Decimal("1200"), 4.0, "CN", "847130"),),
    )
    with pytest.raises(CarrierError) as exc:
        await adapter(fake).purchase_label(
            "PRIORITY_MAIL_INTERNATIONAL|SP|NON_MACHINABLE", request(customs=pricey), "PDF"
        )
    assert "EEI" in exc.value.message and fake.label_body is None


async def test_international_label_needs_customs(fake):
    with pytest.raises(CarrierError) as exc:
        await adapter(fake).purchase_label("PRIORITY_MAIL_INTERNATIONAL", request(customs=None))
    assert "customs" in exc.value.message
