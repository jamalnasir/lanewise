"""Customs declarations through the API (test carriers), and the customs data each carrier
adapter sends (fake carrier servers)."""

import base64
import json
from datetime import date
from decimal import Decimal

import httpx
import pytest
from httpx import AsyncClient

from app.core.db import utcnow
from app.modules.carrier_gateway.adapters import fedex, ups
from app.modules.carrier_gateway.adapters.dhl import DhlExpressAdapter
from app.modules.carrier_gateway.adapters.fedex import FedexAdapter
from app.modules.carrier_gateway.adapters.ups import UpsAdapter
from app.modules.carrier_gateway.base import (
    Address,
    CarrierError,
    Customs,
    CustomsItem,
    Parcel,
    RateRequest,
)
from app.modules.carrier_gateway.customs import needs_customs_between
from tests.conftest import shipment_payload
from tests.test_labels import buy, cheapest_test_quote

TORONTO = {
    "line1": "200 Front St W",
    "postal_code": "M5V 3K2",
    "country": "CA",
    "city": "Toronto",
    "region": "ON",
    "contact": "Maya Chen",
}
DECLARATION = {
    "contents_type": "merchandise",
    "incoterm": "DAP",
    "currency": "USD",
    "importer_tax_id": "123456789RT0001",
    "items": [
        {
            "description": "Men's cotton t-shirts",
            "quantity": 20,
            "unit_value": "12.50",
            "weight_lb": "0.4",
            "origin_country": "us",
            "hs_code": "6109.10.00",
            "sku": "TS-01",
        },
        {
            "description": "Ceramic coffee mugs",
            "quantity": 6,
            "unit_value": "9.00",
            "weight_lb": "1.1",
            "origin_country": "CN",
            "hs_code": "691200",
        },
    ],
}


async def shipment_to(client: AsyncClient, customer_id: str, delivery: dict) -> dict:
    body = shipment_payload(customer_id, length_in=16, width_in=12, height_in=10)
    body["pickup"].update({"line1": "1450 Maritime St", "postal_code": "94607"})
    body["delivery"].update(delivery)
    resp = await client.post("/v1/shipments", json=body)
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_customs_territories():
    assert not needs_customs_between("US", "US") and not needs_customs_between("US", "PR")
    assert not needs_customs_between("DE", "FR")
    assert needs_customs_between("US", "CA") and needs_customs_between("DE", "GB")


async def test_domestic_shipments_need_no_declaration(client: AsyncClient, customer_id: str):
    s = await shipment_to(client, customer_id, {"line1": "500 J St", "postal_code": "95814"})
    info = (await client.get(f"/v1/shipments/{s['id']}/customs")).json()
    assert info == {"required": False, "locked": False, "declaration": None}
    resp = await client.put(f"/v1/shipments/{s['id']}/customs", json=DECLARATION)
    assert resp.status_code == 400


async def test_declare_print_buy_and_lock(client: AsyncClient, customer_id: str):
    s = await shipment_to(client, customer_id, TORONTO)
    sid = s["id"]
    assert (await client.get(f"/v1/shipments/{sid}/customs")).json()["required"] is True

    # No label without a declaration.
    quote = await cheapest_test_quote(client, sid)
    refused = await buy(client, sid, quote)
    assert refused.status_code == 400 and "customs" in refused.text
    assert (await client.get(f"/v1/shipments/{sid}/customs/invoice")).status_code == 400

    # Vague descriptions and malformed HS codes are rejected.
    bad = json.loads(json.dumps(DECLARATION))
    bad["items"][0]["description"] = "goods"
    bad["items"][1]["hs_code"] = "12"
    resp = await client.put(f"/v1/shipments/{sid}/customs", json=bad)
    assert resp.status_code == 422 and "specifically" in resp.text and "HS" in resp.text

    saved = await client.put(f"/v1/shipments/{sid}/customs", json=DECLARATION)
    assert saved.status_code == 200, saved.text
    d = saved.json()["declaration"]
    assert d["invoice_number"] == s["number"] and d["invoice_date"] == utcnow().date().isoformat()
    assert Decimal(d["total_value"]) == Decimal("304.00")
    assert Decimal(d["total_weight_lb"]) == Decimal("14.6")
    assert d["items"][0]["origin_country"] == "US" and d["items"][0]["hs_code"] == "61091000"

    draft = await client.get(f"/v1/shipments/{sid}/customs/invoice")
    assert draft.status_code == 200 and draft.content.startswith(b"%PDF")
    assert b"COMMERCIAL INVOICE" in draft.content and b"Ceramic coffee mugs" in draft.content

    label = await buy(client, sid, quote)
    assert label.status_code == 200, label.text
    info = (await client.get(f"/v1/shipments/{sid}/customs")).json()
    assert info["locked"] is True
    filed = await client.get(f"/v1/shipments/{sid}/customs/invoice")
    assert label.json()["tracking_number"].encode() in filed.content  # the filed copy
    locked = await client.put(f"/v1/shipments/{sid}/customs", json=DECLARATION)
    assert locked.status_code == 409

    assert (await client.post(f"/v1/shipments/{sid}/label/void")).status_code == 200
    changed = DECLARATION | {"incoterm": "DDP"}
    assert (await client.put(f"/v1/shipments/{sid}/customs", json=changed)).status_code == 200


async def test_only_documents_may_be_declared_at_zero(client: AsyncClient, customer_id: str):
    s = await shipment_to(client, customer_id, TORONTO)
    zero = {
        "contents_type": "merchandise",
        "items": [
            {
                "description": "Signed contracts",
                "quantity": 1,
                "unit_value": "0",
                "weight_lb": "0.5",
                "origin_country": "US",
            }
        ],
    }
    assert (await client.put(f"/v1/shipments/{s['id']}/customs", json=zero)).status_code == 422
    docs = zero | {"contents_type": "documents"}
    assert (await client.put(f"/v1/shipments/{s['id']}/customs", json=docs)).status_code == 200


# ---------------------------------------------------------------- carrier payloads

CUSTOMS = Customs(
    contents_type="merchandise",
    incoterm="DDP",
    currency="USD",
    invoice_number="SL-40001",
    invoice_date=date(2026, 12, 2),
    items=(
        CustomsItem("Men's cotton t-shirts", 20, Decimal("12.50"), 0.4, "US", "61091000", "TS-01"),
        CustomsItem("Ceramic coffee mugs", 6, Decimal("9.00"), 1.1, "CN", "691200"),
    ),
)
INTL = RateRequest(
    origin=Address(
        name="Oakland DC",
        line1="1450 Maritime St",
        city="Oakland",
        region="CA",
        postal_code="94607",
        phone="5105550199",
    ),
    destination=Address(
        name="Maya Chen",
        company="Chen Trading",
        line1="200 Front St W",
        city="Toronto",
        region="ON",
        postal_code="M5V 3K2",
        country="CA",
        phone="4165550100",
    ),
    parcels=(Parcel(weight_lb=15, length_in=16, width_in=12, height_in=10),),
    reference="SL-40001",
    customs=CUSTOMS,
)
PDF = base64.b64encode(b"%PDF-1.4 label").decode()
INVOICE = base64.b64encode(b"%PDF-1.4 carrier invoice").decode()


class Capture:
    def __init__(self, responses: dict[str, httpx.Response]):
        self.responses = responses
        self.bodies: dict[str, dict] = {}

    def handler(self, request: httpx.Request) -> httpx.Response:
        for suffix, response in self.responses.items():
            if request.url.path.endswith(suffix):
                if request.content:
                    try:
                        self.bodies[suffix] = json.loads(request.content)
                    except ValueError:
                        pass
                return response
        return httpx.Response(500)

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self.handler))


async def test_dhl_sends_export_declaration_and_keeps_its_invoice():
    cap = Capture(
        {
            "/shipments": httpx.Response(
                201,
                json={
                    "shipmentTrackingNumber": "1234567890",
                    "documents": [
                        {"typeCode": "label", "imageFormat": "PDF", "content": PDF},
                        {"typeCode": "invoice", "imageFormat": "PDF", "content": INVOICE},
                    ],
                },
            ),
        }
    )
    adapter = DhlExpressAdapter(
        account_number="960000000", client_id="k", client_secret="s", http=cap.client()
    )
    result = await adapter.purchase_label("P", INTL, "PDF")
    assert result.invoice_pdf == b"%PDF-1.4 carrier invoice"
    body = cap.bodies["/shipments"]
    content = body["content"]
    assert content["isCustomsDeclarable"] is True and content["incoterm"] == "DDP"
    assert content["declaredValue"] == 304.0 and content["declaredValueCurrency"] == "USD"
    declaration = content["exportDeclaration"]
    assert declaration["invoice"] == {"number": "SL-40001", "date": "2026-12-02"}
    first = declaration["lineItems"][0]
    assert first["quantity"] == {"value": 20, "unitOfMeasurement": "PCS"}
    assert first["commodityCodes"] == [{"typeCode": "outbound", "value": "61091000"}]
    assert first["manufacturerCountry"] == "US" and first["weight"]["netValue"] == 8.0
    assert {"typeCode": "duties-taxes", "number": "960000000"} in body["accounts"]
    assert any(o["typeCode"] == "invoice" for o in body["outputImageProperties"]["imageOptions"])


async def test_fedex_sends_customs_clearance_and_keeps_its_invoice():
    fedex._tokens.clear()
    cap = Capture(
        {
            "/oauth/token": httpx.Response(200, json={"access_token": "t", "expires_in": 3600}),
            "/ship/v1/shipments": httpx.Response(
                200,
                json={
                    "output": {
                        "transactionShipments": [
                            {
                                "masterTrackingNumber": "794953535000",
                                "pieceResponses": [
                                    {
                                        "trackingNumber": "794953535000",
                                        "packageDocuments": [
                                            {"contentType": "LABEL", "encodedLabel": PDF}
                                        ],
                                    }
                                ],
                                "shipmentDocuments": [
                                    {"contentType": "COMMERCIAL_INVOICE", "encodedLabel": INVOICE}
                                ],
                            }
                        ]
                    }
                },
            ),
        }
    )
    adapter = FedexAdapter(
        account_number="740561073", client_id="c", client_secret="s", http=cap.client()
    )
    result = await adapter.purchase_label("INTERNATIONAL_PRIORITY", INTL, "PDF")
    assert result.label_bytes == b"%PDF-1.4 label"
    assert result.invoice_pdf == b"%PDF-1.4 carrier invoice"
    shipment = cap.bodies["/ship/v1/shipments"]["requestedShipment"]
    detail = shipment["customsClearanceDetail"]
    assert detail["dutiesPayment"]["paymentType"] == "SENDER"  # DDP
    assert detail["commercialInvoice"]["shipmentPurpose"] == "SOLD"
    assert detail["totalCustomsValue"] == {"amount": 304.0, "currency": "USD"}
    mugs = detail["commodities"][1]
    assert mugs["harmonizedCode"] == "691200" and mugs["countryOfManufacture"] == "CN"
    assert mugs["customsValue"]["amount"] == 54.0 and mugs["quantity"] == 6
    assert shipment["shippingDocumentSpecification"]["shippingDocumentTypes"] == [
        "COMMERCIAL_INVOICE"
    ]


async def test_ups_sends_international_forms_and_keeps_its_invoice():
    ups._tokens.clear()
    cap = Capture(
        {
            "/security/v1/oauth/token": httpx.Response(
                200, json={"access_token": "t", "expires_in": "3600"}
            ),
            "/ship": httpx.Response(
                200,
                json={
                    "ShipmentResponse": {
                        "ShipmentResults": {
                            "ShipmentIdentificationNumber": "1ZA1B2C30400000001",
                            "PackageResults": [
                                {
                                    "TrackingNumber": "1ZA1B2C30400000001",
                                    "ShippingLabel": {
                                        "GraphicImage": base64.b64encode(b"^XA^XZ").decode()
                                    },
                                }
                            ],
                            "Form": {
                                "Code": "01",
                                "Image": {"ImageFormat": {"Code": "PDF"}, "GraphicImage": INVOICE},
                            },
                        }
                    }
                },
            ),
        }
    )
    adapter = UpsAdapter(
        account_number="A1B2C3", client_id="c", client_secret="s", http=cap.client()
    )
    result = await adapter.purchase_label("65", INTL, "ZPL")
    assert result.invoice_pdf == b"%PDF-1.4 carrier invoice"
    shipment = cap.bodies["/ship"]["ShipmentRequest"]["Shipment"]
    forms = shipment["ShipmentServiceOptions"]["InternationalForms"]
    assert forms["FormType"] == ["01"] and forms["InvoiceDate"] == "20261202"
    assert forms["ReasonForExport"] == "SALE" and forms["TermsOfShipment"] == "DDP"
    assert forms["Contacts"]["SoldTo"]["Address"]["CountryCode"] == "CA"
    shirt = forms["Product"][0]
    assert shirt["Unit"] == {"Number": "20", "Value": "12.50", "UnitOfMeasurement": {"Code": "PCS"}}
    assert shirt["Description"] == ["Men's cotton t-shirts"] and shirt["PartNumber"] == "TS-01"
    assert shipment["InvoiceLineTotal"] == {"CurrencyCode": "USD", "MonetaryValue": "304"}
    charges = shipment["PaymentInformation"]["ShipmentCharge"]
    assert [c["Type"] for c in charges] == ["01", "02"]  # duties billed to the shipper


@pytest.mark.parametrize("adapter_cls", [DhlExpressAdapter, FedexAdapter, UpsAdapter])
async def test_carriers_refuse_international_labels_without_customs(adapter_cls):
    cap = Capture({})
    adapter = adapter_cls(
        account_number="123456", client_id="c", client_secret="s", http=cap.client()
    )
    no_customs = RateRequest(origin=INTL.origin, destination=INTL.destination, parcels=INTL.parcels)
    with pytest.raises(CarrierError) as exc:
        await adapter.purchase_label("X", no_customs, "PDF")
    assert "customs" in exc.value.message
