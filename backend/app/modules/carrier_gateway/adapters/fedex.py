"""FedEx adapter (FedEx REST APIs, OAuth client credentials).

  token   POST {host}/oauth/token                    (form: grant_type, client_id, client_secret)
  rates   POST {host}/rate/v1/rates/quotes
  ship    POST {host}/ship/v1/shipments
  cancel  PUT  {host}/ship/v1/shipments/cancel
  track   POST {host}/track/v1/trackingnumbers
Hosts: sandbox https://apis-sandbox.fedex.com, production https://apis.fedex.com.

FedEx's portal often puts the Track API in a separate project with its own API key and
secret, so tracking can use a second key pair (falls back to the main one).
FedEx returns labels as PDF or ZPLII directly (no image conversion needed).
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

HOSTS = {"sandbox": "https://apis-sandbox.fedex.com", "production": "https://apis.fedex.com"}
TIMEOUT = httpx.Timeout(15.0, connect=5.0)

SERVICES = {
    "FIRST_OVERNIGHT": "FedEx First Overnight",
    "PRIORITY_OVERNIGHT": "FedEx Priority Overnight",
    "STANDARD_OVERNIGHT": "FedEx Standard Overnight",
    "FEDEX_2_DAY_AM": "FedEx 2Day A.M.",
    "FEDEX_2_DAY": "FedEx 2Day",
    "FEDEX_EXPRESS_SAVER": "FedEx Express Saver",
    "FEDEX_GROUND": "FedEx Ground",
    "GROUND_HOME_DELIVERY": "FedEx Home Delivery",
    "FEDEX_GROUND_ECONOMY": "FedEx Ground Economy",
    "INTERNATIONAL_FIRST": "FedEx International First",
    "FEDEX_INTERNATIONAL_PRIORITY_EXPRESS": "FedEx International Priority Express",
    "FEDEX_INTERNATIONAL_PRIORITY": "FedEx International Priority",
    "INTERNATIONAL_PRIORITY": "FedEx International Priority",
    "INTERNATIONAL_ECONOMY": "FedEx International Economy",
    "FEDEX_INTERNATIONAL_CONNECT_PLUS": "FedEx International Connect Plus",
}

_NUMBERS = {
    w: i
    for i, w in enumerate(
        "ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN "
        "FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN TWENTY".split()
    )
}

# OAuth tokens per (environment, client id): reused until a minute before they expire.
_tokens: dict[tuple[str, str], tuple[str, float]] = {}


def service_name(code: str) -> str:
    return SERVICES.get(code, "FedEx " + code.replace("_", " ").title())


def _transit_days(detail: dict[str, Any]) -> int | None:
    """operationalDetail.transitTime is a word like "TWO_DAYS" (Ground) when present."""
    raw = str((detail.get("operationalDetail") or {}).get("transitTime") or "")
    word = raw.split("_", 1)[0]
    if word in _NUMBERS:
        return _NUMBERS[word]
    days = (detail.get("commit") or {}).get("transitDays")
    if isinstance(days, dict):
        days = days.get("minimumTransitTime")
    if isinstance(days, str) and days.split("_", 1)[0] in _NUMBERS:
        return _NUMBERS[days.split("_", 1)[0]]
    return None


def _fedex_address(a: Address) -> dict[str, Any]:
    addr: dict[str, Any] = {
        "city": a.city,
        "stateOrProvinceCode": a.region,
        "postalCode": a.postal_code,
        "countryCode": a.country or "US",
    }
    if a.line1:
        addr["streetLines"] = [a.line1]
    return addr


def _contact(a: Address) -> dict[str, Any]:
    contact: dict[str, Any] = {
        "personName": (a.name or a.company or "Shipping")[:70],
        "phoneNumber": "".join(ch for ch in a.phone if ch.isdigit())[-15:] or "0000000000",
    }
    if a.company:
        contact["companyName"] = a.company[:35]
    return contact


def _packages(request: RateRequest) -> list[dict[str, Any]]:
    out = []
    for i, p in enumerate(request.parcels, start=1):
        pkg: dict[str, Any] = {
            "sequenceNumber": i,
            "groupPackageCount": 1,
            "weight": {"units": "LB", "value": round(max(p.weight_lb, 0.1), 1)},
        }
        if p.length_in and p.width_in and p.height_in:
            # FedEx takes whole inches; round up so the package is never under-declared.
            pkg["dimensions"] = {
                "length": int(-(-p.length_in // 1)),
                "width": int(-(-p.width_in // 1)),
                "height": int(-(-p.height_in // 1)),
                "units": "IN",
            }
        out.append(pkg)
    return out


def _money(value: Any) -> Decimal | None:
    if value in (None, ""):
        return None
    if isinstance(value, dict):  # {"amount": 12.3, "currency": "USD"}
        value = value.get("amount")
        if value in (None, ""):
            return None
    return Decimal(str(value))


def _ship_day(request: RateRequest) -> str:
    """FedEx rejects ship dates in the past, so never send one earlier than today."""
    today = datetime.now(UTC).date()
    day = request.ship_date.date() if request.ship_date else today
    return max(day, today).isoformat()


PURPOSES = {
    "merchandise": "SOLD",
    "gift": "GIFT",
    "sample": "SAMPLE",
    "documents": "NOT_SOLD",
    "returned_goods": "NOT_SOLD",
    "repair": "REPAIR_AND_RETURN",
}


def _customs_detail(customs: Customs, account_number: str) -> dict[str, Any]:
    """requestedShipment.customsClearanceDetail: what's inside, its value, who pays duties."""
    commodities = []
    for item in customs.items:
        amount = {"amount": float(item.unit_value), "currency": customs.currency}
        commodity: dict[str, Any] = {
            "description": item.description[:450],
            "countryOfManufacture": item.origin_country,
            "quantity": item.quantity,
            "quantityUnits": "PCS",
            "numberOfPieces": 1,
            "unitPrice": amount,
            "customsValue": {"amount": float(item.total_value), "currency": customs.currency},
            "weight": {"units": "LB", "value": round(max(item.weight_lb * item.quantity, 0.1), 2)},
        }
        if item.hs_code:
            commodity["harmonizedCode"] = item.hs_code
        if item.sku:
            commodity["partNumber"] = item.sku
        commodities.append(commodity)
    duties: dict[str, Any] = {"paymentType": "SENDER" if customs.incoterm == "DDP" else "RECIPIENT"}
    if customs.incoterm == "DDP":
        duties["payor"] = {"responsibleParty": {"accountNumber": {"value": account_number}}}
    return {
        "dutiesPayment": duties,
        "isDocumentOnly": customs.contents_type == "documents",
        "commercialInvoice": {
            "shipmentPurpose": PURPOSES.get(customs.contents_type, "SOLD"),
            "termsOfSale": customs.incoterm,
            "customerReferences": [
                {"customerReferenceType": "INVOICE_NUMBER", "value": customs.invoice_number}
            ],
        },
        "totalCustomsValue": {"amount": float(customs.total_value), "currency": customs.currency},
        "commodities": commodities,
    }


def _parse_time(raw: str) -> datetime | None:
    if not raw:
        return None
    try:
        when = datetime.fromisoformat(raw)
    except ValueError:
        return None
    return when.astimezone(UTC) if when.tzinfo else when.replace(tzinfo=UTC)


class FedexAdapter(CarrierAdapter):
    code = "fedex"
    name = "FedEx"

    def __init__(
        self,
        *,
        account_number: str,
        client_id: str,
        client_secret: str,
        environment: str = "sandbox",
        track_client_id: str = "",
        track_client_secret: str = "",
        http: httpx.AsyncClient | None = None,
    ):
        if environment not in HOSTS:
            raise ValueError(f"Unknown FedEx environment {environment!r}")
        self.account_number = account_number
        self.environment = environment
        self.host = HOSTS[environment]
        self._keys = {"main": (client_id, client_secret)}
        self._keys["track"] = (
            (track_client_id, track_client_secret)
            if track_client_id and track_client_secret
            else self._keys["main"]
        )
        self._http = http

    # ------------------------------------------------------------ plumbing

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
        errors = body.get("errors") if isinstance(body, dict) else None
        if errors:
            return "; ".join(f"{e.get('message', '')} ({e.get('code', '')})" for e in errors)
        return f"HTTP {resp.status_code}"

    async def _token(self, which: str = "main", force: bool = False) -> str:
        client_id, client_secret = self._keys[which]
        key = (self.environment, client_id)
        cached = _tokens.get(key)
        if cached and not force and cached[1] > time.time() + 60:
            return cached[0]
        client = await self._client()
        try:
            resp = await client.post(
                f"{self.host}/oauth/token",
                data={
                    "grant_type": "client_credentials",
                    "client_id": client_id,
                    "client_secret": client_secret,
                },
            )
        except httpx.HTTPError as exc:
            raise CarrierError(self.code, f"Can't reach FedEx: {exc}", retryable=True) from exc
        if resp.status_code != 200:
            label = (
                "Track API key"
                if which == "track" and self._keys["track"] != self._keys["main"]
                else "credentials"
            )
            raise CarrierError(
                self.code,
                f"FedEx rejected the {label}: {self._error_message(resp)}",
                retryable=resp.status_code >= 500 or resp.status_code == 429,
            )
        body = resp.json()
        token = body["access_token"]
        _tokens[key] = (token, time.time() + int(body.get("expires_in", 3600)))
        return token

    async def _call(self, method: str, path: str, json: dict, which: str = "main") -> dict:
        client = await self._client()
        for attempt in (1, 2):
            headers = {
                "Authorization": f"Bearer {await self._token(which, force=attempt == 2)}",
                "X-locale": "en_US",
                "x-customer-transaction-id": uuid.uuid4().hex,
            }
            try:
                resp = await client.request(
                    method, f"{self.host}{path}", json=json, headers=headers
                )
            except httpx.HTTPError as exc:
                raise CarrierError(self.code, f"Can't reach FedEx: {exc}", retryable=True) from exc
            if resp.status_code == 401 and attempt == 1:
                continue  # token expired early: fetch a new one once
            if resp.status_code >= 400:
                raise CarrierError(
                    self.code,
                    self._error_message(resp),
                    retryable=resp.status_code >= 500 or resp.status_code == 429,
                )
            return resp.json() if resp.content else {}
        raise CarrierError(self.code, "FedEx rejected the access token")

    def _shipment(self, request: RateRequest) -> dict[str, Any]:
        return {
            "shipper": {"address": _fedex_address(request.origin)},
            "recipient": {"address": _fedex_address(request.destination)},
            "pickupType": "DROPOFF_AT_FEDEX_LOCATION",
            "packagingType": "YOUR_PACKAGING",
            "requestedPackageLineItems": _packages(request),
        }

    # ------------------------------------------------------------ CarrierAdapter

    async def verify(self) -> None:
        await self._token("main", force=True)
        if self._keys["track"] != self._keys["main"]:
            await self._token("track", force=True)

    async def rate(self, request: RateRequest) -> list[RateQuote]:
        shipment = self._shipment(request)
        shipment["rateRequestType"] = ["ACCOUNT", "LIST"]
        if request.customs and needs_customs(request.origin, request.destination):
            shipment["customsClearanceDetail"] = _customs_detail(
                request.customs, self.account_number
            )
        shipment["shipDateStamp"] = _ship_day(request)
        body = {
            "accountNumber": {"value": self.account_number},
            "rateRequestControlParameters": {"returnTransitTimes": True},
            "requestedShipment": shipment,
        }
        data = await self._call("POST", "/rate/v1/rates/quotes", body)
        quotes = []
        for detail in (data.get("output") or {}).get("rateReplyDetails", []):
            code = detail.get("serviceType", "")
            rated = detail.get("ratedShipmentDetails") or []
            # Prefer the account (negotiated) price, then the list price.
            chosen = next((r for r in rated if r.get("rateType") == "ACCOUNT"), None) or (
                rated[0] if rated else None
            )
            amount = _money((chosen or {}).get("totalNetCharge"))
            if amount is None:
                continue
            quotes.append(
                RateQuote(
                    carrier=self.code,
                    service=SERVICES.get(code) or detail.get("serviceName") or service_name(code),
                    service_code=code,
                    amount=amount,
                    currency=(chosen or {}).get("currency") or "USD",
                    transit_days=_transit_days(detail),
                    quote_id=f"fedex_{code}_{uuid.uuid4().hex[:8]}",
                )
            )
        return quotes

    async def purchase_label(
        self, service_code: str, request: RateRequest, label_format: str = "PDF"
    ) -> LabelResult:
        zpl = label_format == "ZPL"
        shipment = self._shipment(request)
        shipment.pop("recipient")
        shipment.update(
            {
                "shipDatestamp": _ship_day(request),
                "serviceType": service_code,
                "shipper": {
                    "contact": _contact(request.origin),
                    "address": _fedex_address(request.origin),
                },
                "recipients": [
                    {
                        "contact": _contact(request.destination),
                        "address": _fedex_address(request.destination),
                    }
                ],
                "shippingChargesPayment": {"paymentType": "SENDER"},
                "labelSpecification": {
                    "labelFormatType": "COMMON2D",
                    "labelOrder": "SHIPPING_LABEL_FIRST",
                    "imageType": "ZPLII" if zpl else "PDF",
                    "labelStockType": "STOCK_4X6",
                },
                "totalPackageCount": len(request.parcels),
            }
        )
        international = needs_customs(request.origin, request.destination)
        if international:
            if request.customs is None:
                raise CarrierError(self.code, "This route needs a customs declaration")
            shipment["customsClearanceDetail"] = _customs_detail(
                request.customs, self.account_number
            )
            shipment["shippingDocumentSpecification"] = {
                "shippingDocumentTypes": ["COMMERCIAL_INVOICE"],
                "commercialInvoiceDetail": {
                    "documentFormat": {"stockType": "PAPER_LETTER", "docType": "PDF"}
                },
            }
        if request.reference:
            shipment["requestedPackageLineItems"][0]["customerReferences"] = [
                {"customerReferenceType": "CUSTOMER_REFERENCE", "value": request.reference[:30]}
            ]
        body = {
            "labelResponseOptions": "LABEL",
            "accountNumber": {"value": self.account_number},
            "requestedShipment": shipment,
        }
        data = await self._call("POST", "/ship/v1/shipments", body)
        shipments = (data.get("output") or {}).get("transactionShipments") or []
        if not shipments:
            raise CarrierError(self.code, "FedEx returned no shipment")
        result = shipments[0]
        pieces = result.get("pieceResponses") or []
        documents = [d for p in pieces for d in (p.get("packageDocuments") or [])]
        documents += result.get("shipmentDocuments") or []
        label = next(
            (
                d
                for d in documents
                if d.get("encodedLabel") and "LABEL" in str(d.get("contentType", "LABEL")).upper()
            ),
            None,
        )
        if label is None:
            raise CarrierError(self.code, "FedEx returned no label")
        tracking = result.get("masterTrackingNumber") or (pieces[0] if pieces else {}).get(
            "trackingNumber", ""
        )
        invoice = next(
            (
                d
                for d in result.get("shipmentDocuments") or []
                if d.get("encodedLabel") and "INVOICE" in str(d.get("contentType", "")).upper()
            ),
            None,
        )
        rating = (result.get("completedShipmentDetail") or {}).get("shipmentRating") or {}
        rate_details = rating.get("shipmentRateDetails") or [{}]
        amount = _money(rate_details[0].get("totalNetCharge"))
        currency = rate_details[0].get("currency")
        if amount is None and pieces:
            amount = _money(pieces[0].get("netChargeAmount"))
            currency = currency or pieces[0].get("currency")
        return LabelResult(
            carrier=self.code,
            tracking_number=tracking,
            label_format="ZPL" if zpl else "PDF",
            label_bytes=base64.b64decode(label["encodedLabel"]),
            carrier_shipment_id=tracking,
            amount=amount,
            currency=currency or "USD",
            invoice_pdf=base64.b64decode(invoice["encodedLabel"]) if invoice else None,
        )

    async def void_label(self, carrier_shipment_id: str) -> None:
        data = await self._call(
            "PUT",
            "/ship/v1/shipments/cancel",
            {
                "accountNumber": {"value": self.account_number},
                "trackingNumber": carrier_shipment_id,
                "deletionControl": "DELETE_ALL_PACKAGES",
            },
        )
        if not (data.get("output") or {}).get("cancelledShipment", False):
            alerts = (data.get("output") or {}).get("alerts") or []
            reason = "; ".join(a.get("message", "") for a in alerts) or "not cancelled"
            raise CarrierError(self.code, f"FedEx didn't cancel the label: {reason}")

    async def track(self, tracking_number: str) -> list[TrackingEvent]:
        data = await self._call(
            "POST",
            "/track/v1/trackingnumbers",
            {
                "includeDetailedScans": True,
                "trackingInfo": [{"trackingNumberInfo": {"trackingNumber": tracking_number}}],
            },
            which="track",
        )
        events: list[TrackingEvent] = []
        for complete in (data.get("output") or {}).get("completeTrackResults", []):
            for result in complete.get("trackResults", []):
                error = result.get("error")
                if error and not result.get("scanEvents"):
                    raise CarrierError(
                        self.code,
                        f"{error.get('message', 'Tracking failed')} ({error.get('code', '')})",
                    )
                for scan in result.get("scanEvents") or []:
                    when = _parse_time(scan.get("date", ""))
                    if when is None:
                        continue
                    loc = scan.get("scanLocation") or {}
                    events.append(
                        TrackingEvent(
                            tracking_number=tracking_number,
                            carrier_code=scan.get("eventType", ""),
                            description=(
                                scan.get("exceptionDescription")
                                or scan.get("eventDescription")
                                or ""
                            ).strip(),
                            occurred_at=when,
                            city=(loc.get("city") or "").title(),
                            region=loc.get("stateOrProvinceCode") or "",
                        )
                    )
        events.sort(key=lambda e: e.occurred_at)  # oldest first, whatever order FedEx used
        return events
