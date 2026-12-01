"""DHL Express adapter (MyDHL API, REST, HTTP Basic auth with the API key and secret).

  rates    POST {host}/rates
  ship     POST {host}/shipments                         (201 Created)
  track    GET  {host}/shipments/{number}/tracking?trackingView=all-checkpoints
  check    GET  {host}/address-validate                  (used to test the API key)
Hosts: test https://express.api.dhl.com/mydhlapi/test, production .../mydhlapi.

MyDHL has no call to cancel a created shipment: DHL Express charges for a shipment once it is
picked up or scanned, so voiding a DHL label only marks it void in Lanewise.
International shipments carry the customs declaration as content.exportDeclaration, and DHL
returns its commercial invoice with the label (documents[] typeCode "invoice").
Shapes follow the MyDHL API OpenAPI spec (v2.x); responses are parsed defensively.
"""

import base64
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from email.utils import format_datetime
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

HOSTS = {
    "sandbox": "https://express.api.dhl.com/mydhlapi/test",
    "production": "https://express.api.dhl.com/mydhlapi",
}
TIMEOUT = httpx.Timeout(20.0, connect=5.0)

SERVICES = {
    "P": "DHL Express Worldwide",
    "D": "DHL Express Worldwide (documents)",
    "U": "DHL Express Worldwide (EU)",
    "N": "DHL Express Domestic",
    "1": "DHL Express Domestic 12:00",
    "K": "DHL Express 9:00",
    "E": "DHL Express 9:00",
    "T": "DHL Express 12:00",
    "Y": "DHL Express 12:00",
    "H": "DHL Economy Select",
    "W": "DHL Economy Select",
}

EXPORT_REASONS = {
    "merchandise": "commercial_purpose_or_sale",
    "gift": "gift",
    "sample": "sample",
    "documents": "commercial_purpose_or_sale",
    "returned_goods": "return_to_origin",
    "repair": "temporary",
}


def service_name(code: str) -> str:
    return SERVICES.get(code, f"DHL Express {code}")


def _declarable(request: RateRequest) -> bool:
    """Goods crossing a customs border. Documents travel without a declaration."""
    if not needs_customs(request.origin, request.destination):
        return False
    return not (request.customs and request.customs.contents_type == "documents")


def _export_declaration(customs: Customs) -> dict[str, Any]:
    reason = EXPORT_REASONS.get(customs.contents_type, "commercial_purpose_or_sale")
    lines = []
    for n, item in enumerate(customs.items, start=1):
        weight = round(item.weight_lb * item.quantity, 3)
        line: dict[str, Any] = {
            "number": n,
            "description": item.description[:512],
            "price": float(item.unit_value),
            "quantity": {"value": item.quantity, "unitOfMeasurement": "PCS"},
            "manufacturerCountry": item.origin_country,
            "exportReasonType": reason,
            "weight": {"netValue": weight, "grossValue": weight},
        }
        if item.hs_code:
            line["commodityCodes"] = [{"typeCode": "outbound", "value": item.hs_code}]
        lines.append(line)
    return {
        "lineItems": lines,
        "invoice": {"number": customs.invoice_number, "date": customs.invoice_date.isoformat()},
        "exportReasonType": reason,
        "shipmentType": "personal" if customs.contents_type == "gift" else "commercial",
    }


def _party(a: Address) -> dict[str, Any]:
    postal: dict[str, Any] = {
        "postalCode": a.postal_code,
        "cityName": a.city,
        "countryCode": (a.country or "US").upper(),
        "addressLine1": a.line1 or a.city,
    }
    if a.region:
        postal["provinceCode"] = a.region
    contact = {
        "fullName": (a.name or a.company or "Shipping")[:255],
        "companyName": (a.company or a.name or "Shipping")[:100],
        "phone": "".join(ch for ch in a.phone if ch.isdigit() or ch == "+")[:70] or "0000000000",
    }
    return {"postalAddress": postal, "contactInformation": contact}


def _packages(request: RateRequest) -> list[dict[str, Any]]:
    out = []
    for p in request.parcels:
        out.append(
            {
                "weight": round(max(p.weight_lb, 0.1), 2),
                # Dimensions are required: 1 inch stands in for unknown sizes.
                "dimensions": {
                    "length": max(round(p.length_in, 1), 1),
                    "width": max(round(p.width_in, 1), 1),
                    "height": max(round(p.height_in, 1), 1),
                },
            }
        )
    return out


def _description(request: RateRequest) -> str:
    """What's in the box, for the waybill: the declared items when there are any."""
    if request.customs and request.customs.items:
        names = ", ".join(i.description for i in request.customs.items)
        return names[:70]
    return (request.reference or "Goods")[:70]


def _shipping_time() -> str:
    """'YYYY-MM-DDTHH:MM:SS GMT+00:00', an hour from now (DHL rejects times in the past)."""
    when = datetime.now(UTC) + timedelta(hours=1)
    return when.strftime("%Y-%m-%dT%H:%M:%S") + " GMT+00:00"


def _price(prices: list[dict[str, Any]] | None) -> tuple[Decimal | None, str]:
    """The price billed to the account (BILLC) when DHL gives several currencies."""
    prices = [p for p in prices or [] if p.get("price") not in (None, "")]
    chosen = next((p for p in prices if p.get("currencyType") == "BILLC"), None) or (
        prices[0] if prices else None
    )
    if chosen is None:
        return None, "USD"
    return Decimal(str(chosen["price"])), chosen.get("priceCurrency") or "USD"


def _parse_event_time(e: dict[str, Any]) -> datetime | None:
    date, time_ = e.get("date"), e.get("time") or "00:00:00"
    if not date:
        return None
    offset = (e.get("GMTOffset") or "+00:00").replace("GMT", "").strip() or "+00:00"
    try:
        when = datetime.fromisoformat(f"{date}T{time_}{offset}")
    except ValueError:
        try:
            when = datetime.fromisoformat(f"{date}T{time_}").replace(tzinfo=UTC)
        except ValueError:
            return None
    return when.astimezone(UTC)


class DhlExpressAdapter(CarrierAdapter):
    code = "dhl"
    name = "DHL Express"

    def __init__(
        self,
        *,
        account_number: str,
        client_id: str,  # MyDHL API key (Basic auth user name)
        client_secret: str,  # MyDHL API secret (Basic auth password)
        environment: str = "sandbox",
        http: httpx.AsyncClient | None = None,
    ):
        if environment not in HOSTS:
            raise ValueError(f"Unknown DHL environment {environment!r}")
        self.account_number = account_number
        self.auth = (client_id, client_secret)
        self.environment = environment
        self.host = HOSTS[environment]
        self._http = http

    async def _client(self) -> httpx.AsyncClient:
        if self._http is None:
            self._http = httpx.AsyncClient(timeout=TIMEOUT, verify=system_ssl_context())
        return self._http

    @staticmethod
    def _error_message(resp: httpx.Response) -> str:
        try:
            body = resp.json()
        except ValueError:
            return f"HTTP {resp.status_code}"
        if not isinstance(body, dict):
            return f"HTTP {resp.status_code}"
        parts = [body.get("detail") or body.get("message") or body.get("title") or ""]
        parts += [d for d in body.get("additionalDetails") or [] if isinstance(d, str)]
        message = "; ".join(p for p in parts if p)
        return message or f"HTTP {resp.status_code}"

    @classmethod
    def _auth_error(cls, resp: httpx.Response) -> CarrierError:
        detail = cls._error_message(resp)
        if detail.startswith("HTTP "):
            detail = f"check the API key, secret and environment ({detail})"
        return CarrierError("dhl", f"DHL rejected the API key: {detail}")

    async def _request(
        self, method: str, path: str, *, json: dict | None = None, params: dict | None = None
    ) -> httpx.Response:
        client = await self._client()
        headers = {
            "Accept": "application/json",
            "Message-Reference": uuid.uuid4().hex,
            "Message-Reference-Date": format_datetime(datetime.now(UTC), usegmt=True),
            "Plugin-Name": "Lanewise",
        }
        try:
            return await client.request(
                method,
                f"{self.host}{path}",
                json=json,
                params=params,
                headers=headers,
                auth=self.auth,
            )
        except httpx.HTTPError as exc:
            raise CarrierError(self.code, f"Can't reach DHL: {exc}", retryable=True) from exc

    async def _call(self, method: str, path: str, **kwargs: Any) -> dict:
        resp = await self._request(method, path, **kwargs)
        if resp.status_code in (401, 403):
            raise self._auth_error(resp)
        if resp.status_code >= 400:
            raise CarrierError(
                self.code,
                self._error_message(resp),
                retryable=resp.status_code >= 500 or resp.status_code == 429,
            )
        return resp.json() if resp.content else {}

    # ------------------------------------------------------------ CarrierAdapter

    async def verify(self) -> None:
        """DHL has no token call: make a cheap authenticated request. Only an auth failure
        counts; other answers mean the key itself was accepted."""
        resp = await self._request(
            "GET",
            "/address-validate",
            params={
                "type": "delivery",
                "countryCode": "US",
                "postalCode": "10001",
                "cityName": "New York",
            },
        )
        if resp.status_code in (401, 403):
            raise self._auth_error(resp)
        if resp.status_code >= 500:
            raise CarrierError(self.code, "DHL is unavailable right now", retryable=True)

    async def rate(self, request: RateRequest) -> list[RateQuote]:
        def details(a: Address) -> dict[str, Any]:
            return {
                "postalCode": a.postal_code,
                "cityName": a.city,
                "countryCode": (a.country or "US").upper(),
            }

        body = {
            "customerDetails": {
                "shipperDetails": details(request.origin),
                "receiverDetails": details(request.destination),
            },
            "accounts": [{"typeCode": "shipper", "number": self.account_number}],
            "plannedShippingDateAndTime": _shipping_time(),
            "unitOfMeasurement": "imperial",
            "isCustomsDeclarable": _declarable(request),
            "packages": _packages(request),
        }
        if request.customs and _declarable(request):
            body["monetaryAmount"] = [
                {
                    "typeCode": "declaredValue",
                    "value": float(request.customs.total_value),
                    "currency": request.customs.currency,
                }
            ]
        data = await self._call("POST", "/rates", json=body)
        quotes = []
        for product in data.get("products") or []:
            code = product.get("productCode", "")
            amount, currency = _price(product.get("totalPrice"))
            if not code or amount is None or amount <= 0:  # 0 = not offered on this route
                continue
            days = (product.get("deliveryCapabilities") or {}).get("totalTransitDays")
            quotes.append(
                RateQuote(
                    carrier=self.code,
                    service=SERVICES.get(code) or product.get("productName") or service_name(code),
                    service_code=code,
                    amount=amount,
                    currency=currency,
                    transit_days=int(days) if str(days or "").isdigit() else None,
                    quote_id=f"dhl_{code}_{uuid.uuid4().hex[:8]}",
                )
            )
        return quotes

    async def purchase_label(
        self, service_code: str, request: RateRequest, label_format: str = "PDF"
    ) -> LabelResult:
        customs = request.customs
        declarable = _declarable(request)
        if declarable and customs is None:
            raise CarrierError(self.code, "This route needs a customs declaration")
        zpl = label_format == "ZPL"
        packages = _packages(request)
        if request.reference:
            packages[0]["customerReferences"] = [
                {"value": request.reference[:35], "typeCode": "CU"}
            ]
        body = {
            "plannedShippingDateAndTime": _shipping_time(),
            "pickup": {"isRequested": False},
            "productCode": service_code,
            "accounts": [{"typeCode": "shipper", "number": self.account_number}],
            "outputImageProperties": {
                "encodingFormat": "zpl" if zpl else "pdf",
                "imageOptions": [{"typeCode": "label", "isRequested": True}]
                + (
                    [
                        {
                            "typeCode": "invoice",
                            "templateName": "COMMERCIAL_INVOICE_P_10",
                            "invoiceType": "commercial",
                            "isRequested": True,
                        }
                    ]
                    if declarable
                    else []
                ),
            },
            "customerDetails": {
                "shipperDetails": _party(request.origin),
                "receiverDetails": _party(request.destination),
            },
            "content": {
                "packages": packages,
                "isCustomsDeclarable": declarable,
                "description": _description(request),
                "incoterm": customs.incoterm if customs else "DAP",
                "unitOfMeasurement": "imperial",
            },
        }
        if declarable and customs is not None:
            body["content"] |= {
                "declaredValue": float(customs.total_value),
                "declaredValueCurrency": customs.currency,
                "exportDeclaration": _export_declaration(customs),
            }
            if customs.incoterm == "DDP":
                body["accounts"].append({"typeCode": "duties-taxes", "number": self.account_number})
        data = await self._call("POST", "/shipments", json=body)
        tracking = data.get("shipmentTrackingNumber") or ""
        label = next(
            (
                d
                for d in data.get("documents") or []
                if d.get("content") and str(d.get("typeCode", "label")).lower() == "label"
            ),
            None,
        )
        if not tracking or label is None:
            raise CarrierError(self.code, "DHL returned no label")
        invoice = next(
            (
                d
                for d in data.get("documents") or []
                if d.get("content") and str(d.get("typeCode", "")).lower() == "invoice"
            ),
            None,
        )
        amount, currency = _price(data.get("shipmentCharges"))
        return LabelResult(
            carrier=self.code,
            tracking_number=str(tracking),
            label_format="ZPL" if zpl else "PDF",
            label_bytes=base64.b64decode(label["content"]),
            carrier_shipment_id=str(tracking),
            amount=amount,
            currency=currency,
            invoice_pdf=base64.b64decode(invoice["content"]) if invoice else None,
        )

    async def void_label(self, carrier_shipment_id: str) -> None:
        """MyDHL can't cancel a shipment; DHL charges only once it's picked up or scanned."""
        return None

    async def track(self, tracking_number: str) -> list[TrackingEvent]:
        data = await self._call(
            "GET",
            f"/shipments/{tracking_number}/tracking",
            params={"trackingView": "all-checkpoints", "levelOfDetail": "shipment"},
        )
        events: list[TrackingEvent] = []
        for shipment in data.get("shipments") or []:
            for e in shipment.get("events") or []:
                when = _parse_event_time(e)
                if when is None:
                    continue
                area = ((e.get("serviceArea") or [{}])[0].get("description") or "").split(" - ")
                events.append(
                    TrackingEvent(
                        tracking_number=tracking_number,
                        carrier_code=e.get("typeCode", ""),
                        description=(e.get("description") or "").strip(),
                        occurred_at=when,
                        city=area[0].strip().title() if area and area[0] else "",
                        region="",
                    )
                )
        events.sort(key=lambda ev: ev.occurred_at)
        return events
