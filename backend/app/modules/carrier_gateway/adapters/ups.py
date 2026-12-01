"""UPS adapter (REST APIs, OAuth client credentials).

Endpoints and shapes follow UPS's published OpenAPI specs (github.com/UPS-API/api-documentation):
  token   POST {host}/security/v1/oauth/token          (HTTP Basic client_id:secret)
  rates   POST {host}/api/rating/v2409/Shop
  ship    POST {host}/api/shipments/v2409/ship
  void    DELETE {host}/api/shipments/v2409/void/cancel/{shipmentIdentificationNumber}
  track   GET  {host}/api/track/v1/details/{trackingNumber}
Hosts: sandbox (CIE) https://wwwcie.ups.com, production https://onlinetools.ups.com.

UPS labels come back as GIF or ZPL (no PDF): GIF is converted to a 4x6 PDF here.
"""

import base64
import time
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import httpx

from app.modules.carrier_gateway.base import (
    Address,
    CarrierAdapter,
    CarrierError,
    Customs,
    LabelResult,
    RateQuote,
    RateRequest,
    TrackingEvent,
)
from app.modules.carrier_gateway.customs import needs_customs
from app.modules.carrier_gateway.http import system_ssl_context
from app.modules.carrier_gateway.labels import image_to_4x6_pdf

HOSTS = {"sandbox": "https://wwwcie.ups.com", "production": "https://onlinetools.ups.com"}
API_VERSION = "v2409"
TIMEOUT = httpx.Timeout(15.0, connect=5.0)

SERVICES = {
    "01": "UPS Next Day Air",
    "02": "UPS 2nd Day Air",
    "03": "UPS Ground",
    "12": "UPS 3 Day Select",
    "13": "UPS Next Day Air Saver",
    "14": "UPS Next Day Air Early",
    "59": "UPS 2nd Day Air A.M.",
    "07": "UPS Worldwide Express",
    "08": "UPS Worldwide Expedited",
    "11": "UPS Standard",
    "54": "UPS Worldwide Express Plus",
    "65": "UPS Worldwide Saver",
    "93": "UPS Ground Saver",
}

# OAuth tokens per (environment, client id): reused until a minute before they expire.
_tokens: dict[tuple[str, str], tuple[str, float]] = {}


def _money(node: dict[str, Any] | None) -> Decimal | None:
    if not node or node.get("MonetaryValue") in (None, ""):
        return None
    return Decimal(str(node["MonetaryValue"]))


def _ups_address(a: Address) -> dict[str, Any]:
    addr: dict[str, Any] = {
        "City": a.city,
        "StateProvinceCode": a.region,
        "PostalCode": a.postal_code,
        "CountryCode": a.country or "US",
    }
    if a.line1:
        addr["AddressLine"] = [a.line1]
    return addr


def _party(a: Address, *, shipper_number: str | None = None) -> dict[str, Any]:
    party: dict[str, Any] = {
        "Name": (a.company or a.name or "Lanewise customer")[:35],
        "Address": _ups_address(a),
    }
    if a.name and a.company:
        party["AttentionName"] = a.name[:35]
    if a.phone:
        party["Phone"] = {"Number": "".join(ch for ch in a.phone if ch.isdigit())[:15]}
    if shipper_number:
        party["ShipperNumber"] = shipper_number
    return party


def _packages(request: RateRequest, packaging_key: str) -> list[dict[str, Any]]:
    out = []
    for p in request.parcels:
        pkg: dict[str, Any] = {
            packaging_key: {"Code": "02"},  # customer-supplied package
            "PackageWeight": {
                "UnitOfMeasurement": {"Code": "LBS"},
                "Weight": f"{max(p.weight_lb, 0.1):.1f}",
            },
        }
        if p.length_in and p.width_in and p.height_in:
            pkg["Dimensions"] = {
                "UnitOfMeasurement": {"Code": "IN"},
                "Length": f"{p.length_in:g}",
                "Width": f"{p.width_in:g}",
                "Height": f"{p.height_in:g}",
            }
        out.append(pkg)
    return out


EXPORT_REASONS = {
    "merchandise": "SALE",
    "gift": "GIFT",
    "sample": "SAMPLE",
    "documents": "DOCUMENTS",
    "returned_goods": "RETURN",
    "repair": "REPAIR",
}


def _international_forms(customs: Customs, receiver: Address) -> dict[str, Any]:
    """ShipmentServiceOptions.InternationalForms with FormType 01 (commercial invoice)."""
    products = []
    for n, item in enumerate(customs.items, start=1):
        words = item.description
        product: dict[str, Any] = {
            # Up to three lines of 35 characters.
            "Description": [words[i : i + 35] for i in range(0, min(len(words), 105), 35)],
            "Unit": {
                "Number": str(item.quantity),
                "Value": f"{item.unit_value:.2f}",
                "UnitOfMeasurement": {"Code": "PCS"},
            },
            "OriginCountryCode": item.origin_country,
            "PartNumber": (item.sku or f"ITEM{n}")[:35],
        }
        if item.hs_code:
            product["CommodityCode"] = item.hs_code
        products.append(product)
    sold_to = _party(receiver)
    sold_to["AttentionName"] = sold_to.get("AttentionName") or sold_to["Name"]
    sold_to.setdefault("Phone", {"Number": "0000000000"})
    return {
        "FormType": ["01"],
        "InvoiceNumber": customs.invoice_number[:35],
        "InvoiceDate": customs.invoice_date.strftime("%Y%m%d"),
        "ReasonForExport": EXPORT_REASONS.get(customs.contents_type, "SALE"),
        "CurrencyCode": customs.currency,
        "TermsOfShipment": customs.incoterm,
        "Contacts": {"SoldTo": sold_to},
        "Product": products,
    }


class UpsAdapter(CarrierAdapter):
    code = "ups"
    name = "UPS"

    def __init__(
        self,
        *,
        account_number: str,
        client_id: str,
        client_secret: str,
        environment: str = "sandbox",
        http: httpx.AsyncClient | None = None,
    ):
        if environment not in HOSTS:
            raise ValueError(f"Unknown UPS environment {environment!r}")
        self.account_number = account_number
        self.client_id = client_id
        self.client_secret = client_secret
        self.environment = environment
        self.host = HOSTS[environment]
        self._http = http

    # ------------------------------------------------------------ plumbing

    async def _client(self) -> httpx.AsyncClient:
        if self._http is None:
            self._http = httpx.AsyncClient(timeout=TIMEOUT, verify=system_ssl_context())
        return self._http

    @staticmethod
    def _error_message(resp: httpx.Response) -> str:
        try:
            errors = resp.json().get("response", {}).get("errors", [])
            if errors:
                return "; ".join(f"{e.get('message', '')} ({e.get('code', '')})" for e in errors)
        except ValueError:
            pass
        return f"HTTP {resp.status_code}"

    async def _token(self, force: bool = False) -> str:
        key = (self.environment, self.client_id)
        cached = _tokens.get(key)
        if cached and not force and cached[1] > time.time() + 60:
            return cached[0]
        client = await self._client()
        try:
            resp = await client.post(
                f"{self.host}/security/v1/oauth/token",
                data={"grant_type": "client_credentials"},
                auth=(self.client_id, self.client_secret),
                headers={"x-merchant-id": self.account_number},
            )
        except httpx.HTTPError as exc:
            raise CarrierError(self.code, f"Can't reach UPS: {exc}", retryable=True) from exc
        if resp.status_code != 200:
            raise CarrierError(
                self.code,
                f"UPS rejected the credentials: {self._error_message(resp)}",
                retryable=resp.status_code >= 500 or resp.status_code == 429,
            )
        body = resp.json()
        token = body["access_token"]
        _tokens[key] = (token, time.time() + int(body.get("expires_in", "3600")))
        return token

    async def _call(
        self, method: str, path: str, json: dict | None = None, params: dict | None = None
    ) -> dict:
        client = await self._client()
        for attempt in (1, 2):
            headers = {
                "Authorization": f"Bearer {await self._token(force=attempt == 2)}",
                "transId": uuid.uuid4().hex,
                "transactionSrc": "lanewise",
            }
            try:
                resp = await client.request(
                    method, f"{self.host}{path}", json=json, params=params, headers=headers
                )
            except httpx.HTTPError as exc:
                raise CarrierError(self.code, f"Can't reach UPS: {exc}", retryable=True) from exc
            if resp.status_code == 401 and attempt == 1:
                continue  # token expired early: fetch a new one once
            if resp.status_code >= 400:
                raise CarrierError(
                    self.code,
                    self._error_message(resp),
                    retryable=resp.status_code >= 500 or resp.status_code == 429,
                )
            return resp.json() if resp.content else {}
        raise CarrierError(self.code, "UPS rejected the access token")

    # ------------------------------------------------------------ CarrierAdapter

    async def verify(self) -> None:
        await self._token(force=True)

    async def rate(self, request: RateRequest) -> list[RateQuote]:
        body = {
            "RateRequest": {
                "Request": {
                    "TransactionReference": {"CustomerContext": request.reference or "rate"}
                },
                "Shipment": {
                    "Shipper": _party(request.origin, shipper_number=self.account_number),
                    "ShipFrom": _party(request.origin),
                    "ShipTo": _party(request.destination),
                    "PaymentDetails": {
                        "ShipmentCharge": [
                            {"Type": "01", "BillShipper": {"AccountNumber": self.account_number}}
                        ]
                    },
                    "ShipmentRatingOptions": {"NegotiatedRatesIndicator": "Y"},
                    "NumOfPieces": str(len(request.parcels)),
                    "Package": _packages(request, "PackagingType"),
                },
            }
        }
        data = await self._call("POST", f"/api/rating/{API_VERSION}/Shop", json=body)
        rated = data.get("RateResponse", {}).get("RatedShipment", [])
        if isinstance(rated, dict):  # older versions returned an object for a single rate
            rated = [rated]
        quotes = []
        for r in rated:
            code = r.get("Service", {}).get("Code", "")
            negotiated = (r.get("NegotiatedRateCharges") or {}).get("TotalCharge")
            total = negotiated or r.get("TotalCharges")
            amount = _money(total)
            if amount is None:
                continue
            days = (r.get("GuaranteedDelivery") or {}).get("BusinessDaysInTransit")
            quotes.append(
                RateQuote(
                    carrier=self.code,
                    service=SERVICES.get(code, f"UPS service {code}"),
                    service_code=code,
                    amount=amount,
                    currency=(total or {}).get("CurrencyCode", "USD"),
                    transit_days=int(days) if days and str(days).isdigit() else None,
                    quote_id=f"ups_{code}_{uuid.uuid4().hex[:8]}",
                )
            )
        return quotes

    async def purchase_label(
        self, service_code: str, request: RateRequest, label_format: str = "PDF"
    ) -> LabelResult:
        image_code = "ZPL" if label_format == "ZPL" else "GIF"
        label_spec: dict[str, Any] = {"LabelImageFormat": {"Code": image_code}}
        if image_code == "ZPL":
            label_spec["LabelStockSize"] = {"Height": "6", "Width": "4"}
        body = {
            "ShipmentRequest": {
                "Request": {
                    "RequestOption": "nonvalidate",
                    "TransactionReference": {"CustomerContext": request.reference or "ship"},
                },
                "Shipment": {
                    "Description": (request.reference or "Lanewise shipment")[:50],
                    "Shipper": _party(request.origin, shipper_number=self.account_number),
                    "ShipFrom": _party(request.origin),
                    "ShipTo": _party(request.destination),
                    "PaymentInformation": {
                        "ShipmentCharge": {
                            "Type": "01",
                            "BillShipper": {"AccountNumber": self.account_number},
                        }
                    },
                    "ShipmentRatingOptions": {"NegotiatedRatesIndicator": "Y"},
                    "Service": {"Code": service_code},
                    "Package": _packages(request, "Packaging"),
                },
                "LabelSpecification": label_spec,
            }
        }
        shipment = body["ShipmentRequest"]["Shipment"]
        customs = request.customs
        if needs_customs(request.origin, request.destination):
            if customs is None:
                raise CarrierError(self.code, "This route needs a customs declaration")
            if customs.contents_type != "documents":
                shipment["ShipmentServiceOptions"] = {
                    "InternationalForms": _international_forms(customs, request.destination)
                }
            origin = (request.origin.country or "US").upper()
            if origin == "US" and (request.destination.country or "").upper() in ("CA", "PR"):
                shipment["InvoiceLineTotal"] = {
                    "CurrencyCode": customs.currency,
                    "MonetaryValue": str(max(int(customs.total_value.to_integral_value()), 1)),
                }
            if customs.incoterm == "DDP":  # bill duties and taxes (charge type 02) to the shipper
                shipment["PaymentInformation"]["ShipmentCharge"] = [
                    shipment["PaymentInformation"]["ShipmentCharge"],
                    {"Type": "02", "BillShipper": {"AccountNumber": self.account_number}},
                ]
        data = await self._call("POST", f"/api/shipments/{API_VERSION}/ship", json=body)
        results = data.get("ShipmentResponse", {}).get("ShipmentResults", {})
        packages = results.get("PackageResults") or []
        if isinstance(packages, dict):
            packages = [packages]
        if not packages:
            raise CarrierError(self.code, "UPS returned no label")
        first = packages[0]
        raw = base64.b64decode(first["ShippingLabel"]["GraphicImage"])
        label = raw if image_code == "ZPL" else image_to_4x6_pdf(raw)
        negotiated = (results.get("NegotiatedRateCharges") or {}).get("TotalCharge")
        total = negotiated or (results.get("ShipmentCharges") or {}).get("TotalCharges")
        form_image = ((results.get("Form") or {}).get("Image") or {}).get("GraphicImage")
        return LabelResult(
            carrier=self.code,
            tracking_number=first.get("TrackingNumber", ""),
            label_format="ZPL" if image_code == "ZPL" else "PDF",
            label_bytes=label,
            carrier_shipment_id=results.get(
                "ShipmentIdentificationNumber", first.get("TrackingNumber", "")
            ),
            amount=_money(total),
            currency=(total or {}).get("CurrencyCode", "USD"),
            invoice_pdf=base64.b64decode(form_image) if form_image else None,
        )

    async def void_label(self, carrier_shipment_id: str) -> None:
        await self._call(
            "DELETE", f"/api/shipments/{API_VERSION}/void/cancel/{carrier_shipment_id.upper()}"
        )

    async def track(self, tracking_number: str) -> list[TrackingEvent]:
        data = await self._call(
            "GET", f"/api/track/v1/details/{tracking_number}", params={"locale": "en_US"}
        )
        events: list[TrackingEvent] = []
        for shipment in data.get("trackResponse", {}).get("shipment", []):
            for package in shipment.get("package", []):
                for activity in package.get("activity", []):
                    status = activity.get("status", {})
                    # "OT" (out for delivery today) is reported as type "I"; keep it distinct.
                    raw = "OT" if status.get("code") == "OT" else status.get("type", "")
                    date = activity.get("gmtDate") or activity.get("date", "")
                    tm = activity.get("gmtTime") or activity.get("time", "000000")
                    try:
                        when = datetime.strptime(
                            f"{date}{tm.replace(':', '')[:6].ljust(6, '0')}", "%Y%m%d%H%M%S"
                        ).replace(tzinfo=UTC)
                    except ValueError:
                        continue
                    addr = (activity.get("location") or {}).get("address") or {}
                    events.append(
                        TrackingEvent(
                            tracking_number=tracking_number,
                            carrier_code=raw,
                            description=status.get("description", "").strip().title(),
                            occurred_at=when,
                            city=(addr.get("city") or "").title(),
                            region=addr.get("stateProvince") or "",
                        )
                    )
        events.sort(key=lambda e: e.occurred_at)  # UPS lists newest first
        return events
