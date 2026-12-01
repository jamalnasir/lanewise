"""USPS adapter (USPS APIs v3, OAuth client credentials). Shipments leave from the US.

  token    POST {host}/oauth2/v3/token
  payment  POST {host}/payments/v3/payment-authorization   -> paymentAuthorizationToken
  rates    POST {host}/shipments/v3/options/search          (all mail classes at once)
  label    POST {host}/labels/v3/label                      (+ X-Payment-Authorization-Token)
  cancel   DELETE {host}/labels/v3/label/{trackingNumber}   (refund request)
  intl     POST {host}/international-prices/v3/total-rates/search   (one call per mail class)
           POST {host}/international-labels/v3/international-label  (with customsForm)
           DELETE {host}/international-labels/v3/international-label/{trackingNumber}
  track    GET  {host}/tracking/v3/tracking/{trackingNumber}?expand=DETAIL
Hosts: test (TEM) https://apis-tem.usps.com, production https://apis.usps.com.

Labels are paid from the company's USPS Enterprise Payment System (EPS) account, identified by
its CRID and Mailer IDs (MID). USPS did not publish a readable OpenAPI spec when this was
written: shapes follow USPS's Postman collection (github.com/USPS/api-examples), and responses
are parsed defensively (the label call may answer with JSON or multipart).
"""

import asyncio
import base64
import email
import email.policy
import json as jsonlib
import re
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
from app.modules.carrier_gateway.http import system_ssl_context

HOSTS = {"sandbox": "https://apis-tem.usps.com", "production": "https://apis.usps.com"}
TIMEOUT = httpx.Timeout(20.0, connect=5.0)
PAYMENT_TOKEN_SECONDS = 30 * 60  # USPS doesn't state a lifetime; refresh well before an hour

SERVICES = {
    "USPS_GROUND_ADVANTAGE": "USPS Ground Advantage",
    "PRIORITY_MAIL": "USPS Priority Mail",
    "PRIORITY_MAIL_EXPRESS": "USPS Priority Mail Express",
    "PARCEL_SELECT": "USPS Parcel Select",
    "MEDIA_MAIL": "USPS Media Mail",
    "LIBRARY_MAIL": "USPS Library Mail",
    "BOUND_PRINTED_MATTER": "USPS Bound Printed Matter",
    "USPS_CONNECT_LOCAL": "USPS Connect Local",
    "USPS_CONNECT_REGIONAL": "USPS Connect Regional",
    "FIRST-CLASS_PACKAGE_INTERNATIONAL_SERVICE": "USPS First-Class Package International",
    "PRIORITY_MAIL_INTERNATIONAL": "USPS Priority Mail International",
    "PRIORITY_MAIL_EXPRESS_INTERNATIONAL": "USPS Priority Mail Express International",
}
INTERNATIONAL_CLASSES = (
    "PRIORITY_MAIL_INTERNATIONAL",
    "PRIORITY_MAIL_EXPRESS_INTERNATIONAL",
    "FIRST-CLASS_PACKAGE_INTERNATIONAL_SERVICE",  # up to 4 lb
)
FIRST_CLASS_MAX_LB = 4.0
# Places USPS delivers as domestic mail.
DOMESTIC = {"US", "PR", "VI", "GU", "AS", "MP"}
INTL_PREFIX = "INTL:"  # carrier_shipment_id prefix: which cancel endpoint to use
CONTENT_TYPES = {
    "merchandise": "MERCHANDISE",
    "gift": "GIFT",
    "sample": "COMMERCIAL_SAMPLE",
    "documents": "DOCUMENT",
    "returned_goods": "RETURNED_GOODS",
    "repair": "OTHER",
}
# US export rule: goods over $2,500 per HS code need an EEI filing (an ITN). Below that the
# customs form carries the exemption citation instead.
EEI_EXEMPT = "NOEEI 30.37(a)"
EEI_THRESHOLD = Decimal("2500")

_tokens: dict[tuple[str, str], tuple[str, float]] = {}
_payment_tokens: dict[tuple[str, str, str], tuple[str, float]] = {}

# Tracking: USPS event codes seen in real responses, then wording for codes we don't know.
LABEL_CODES = {"GX", "MA"}
DELIVERED_CODES = {"01"}
OUT_FOR_DELIVERY_CODES = {"OF"}
ACCEPTED_CODES = {"03", "OA"}
_KEYWORDS = (
    ("RETURN TO SENDER", "RETURNED"),
    ("RETURNED", "RETURNED"),
    ("OUT FOR DELIVERY", "OF"),
    ("DELIVERED", "01"),
    ("LABEL CREATED", "GX"),
    ("PRE-SHIPMENT", "GX"),
    ("AWAITING ITEM", "GX"),
    ("ACCEPTED", "03"),
    ("PICKED UP", "03"),
    ("IN POSSESSION", "03"),
    ("NOTICE LEFT", "EXCEPTION"),
    ("UNDELIVERABLE", "EXCEPTION"),
    ("REFUSED", "EXCEPTION"),
    ("DAMAGED", "EXCEPTION"),
    ("ALERT", "EXCEPTION"),
    ("ARRIVED", "IN_TRANSIT"),
    ("DEPARTED", "IN_TRANSIT"),
    ("IN TRANSIT", "IN_TRANSIT"),
    ("PROCESSED", "IN_TRANSIT"),
)


def service_name(code: str) -> str:
    mail_class = code.split("|", 1)[0]
    return SERVICES.get(mail_class, "USPS " + mail_class.replace("_", " ").title())


def event_code(code: str, description: str) -> str:
    """The raw USPS code when it's one we know, otherwise one derived from the wording."""
    code = (code or "").upper()
    if code in LABEL_CODES | DELIVERED_CODES | OUT_FOR_DELIVERY_CODES | ACCEPTED_CODES:
        return code
    text = (description or "").upper()
    for words, mapped in _KEYWORDS:
        if words in text:
            return mapped
    return code or "UNKNOWN"


def _zip(postal: str) -> tuple[str, str]:
    digits = re.sub(r"\D", "", postal or "")
    return digits[:5], digits[5:9]


def _address(a: Address) -> dict[str, Any]:
    zip5, plus4 = _zip(a.postal_code)
    first, _, last = (a.name or "").strip().partition(" ")
    out: dict[str, Any] = {
        "streetAddress": a.line1,
        "city": a.city,
        "state": a.region,
        "ZIPCode": zip5,
    }
    if plus4:
        out["ZIPPlus4"] = plus4
    if first:
        out["firstName"] = first[:50]
    if last:
        out["lastName"] = last[:50]
    if a.company:
        out["firm"] = a.company[:50]
    phone = "".join(ch for ch in a.phone if ch.isdigit())[-10:]
    if phone:
        out["phone"] = phone
    return out


def _intl_address(a: Address) -> dict[str, Any]:
    first, _, last = (a.name or "").strip().partition(" ")
    country = (a.country or "").upper()
    out: dict[str, Any] = {
        "streetAddress": a.line1,
        "city": a.city,
        "province": a.region,
        "postalCode": a.postal_code,
        "country": country,
        "countryISOAlpha2Code": country,
    }
    if first:
        out["firstName"] = first[:50]
    if last:
        out["lastName"] = last[:50]
    if a.company:
        out["firm"] = a.company[:50]
    phone = "".join(ch for ch in a.phone if ch.isdigit() or ch == "+")[:20]
    if phone:
        out["phone"] = phone
    return out


def _customs_form(customs: Customs) -> dict[str, Any]:
    by_hs: dict[str, Decimal] = {}
    for item in customs.items:
        key = item.hs_code or item.description
        by_hs[key] = by_hs.get(key, Decimal(0)) + item.total_value
    if customs.currency == "USD" and max(by_hs.values(), default=Decimal(0)) > EEI_THRESHOLD:
        raise CarrierError(
            "usps",
            "Goods over $2,500 per HS code need an EEI filing (ITN), which Lanewise does not "
            "collect yet. Ship this one with UPS, FedEx or DHL",
        )
    form: dict[str, Any] = {
        "customsContentType": CONTENT_TYPES.get(customs.contents_type, "OTHER"),
        "invoiceNumber": customs.invoice_number[:15],
        "AESITN": EEI_EXEMPT,
        "contents": [
            {
                "itemDescription": item.description[:30],
                "itemQuantity": item.quantity,
                "itemValue": float(item.unit_value),
                "itemTotalValue": float(item.total_value),
                "weightUOM": "lb",
                "itemWeight": round(item.weight_lb, 3),
                "itemTotalWeight": round(item.weight_lb * item.quantity, 3),
                **({"HSTariffNumber": item.hs_code} if item.hs_code else {}),
                "countryofOrigin": item.origin_country,
            }
            for item in customs.items
        ],
    }
    if customs.contents_type == "repair":
        form["contentComments"] = "Repair or warranty"
    return form


def _rate_options(data: Any) -> list[dict[str, Any]]:
    """Every rate option in a price response, wherever the response nests them."""
    found: list[dict[str, Any]] = []

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            for option in node.get("rateOptions") or []:
                found.append(option)
            for key, value in node.items():
                if key != "rateOptions":
                    walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)

    walk(data)
    if not found and isinstance(data, dict) and ("totalBasePrice" in data or "totalPrice" in data):
        found.append(data)
    return found


def _parse_time(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        when = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    return when.astimezone(UTC) if when.tzinfo else when.replace(tzinfo=UTC)


def _days(commitment: dict[str, Any] | None) -> int | None:
    match = re.match(r"\s*(\d+)", str((commitment or {}).get("name") or ""))
    return int(match.group(1)) if match else None


class UspsAdapter(CarrierAdapter):
    code = "usps"
    name = "USPS"

    def __init__(
        self,
        *,
        account_number: str,  # EPS account number
        client_id: str,
        client_secret: str,
        crid: str,
        mid: str,
        manifest_mid: str = "",
        environment: str = "sandbox",
        http: httpx.AsyncClient | None = None,
    ):
        if environment not in HOSTS:
            raise ValueError(f"Unknown USPS environment {environment!r}")
        self.account_number = account_number
        self.client_id = client_id
        self.client_secret = client_secret
        self.crid = crid
        self.mid = mid
        self.manifest_mid = manifest_mid or mid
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
            body = resp.json()
        except ValueError:
            return (resp.text or "").strip()[:300] or f"HTTP {resp.status_code}"
        if isinstance(body, dict):
            err = body.get("error")
            if isinstance(err, dict):
                details = [e.get("detail") or e.get("title") or "" for e in err.get("errors") or []]
                msg = "; ".join(d for d in details if d) or err.get("message", "")
                code = err.get("code", "")
                return f"{msg} ({code})" if code else msg or f"HTTP {resp.status_code}"
            if isinstance(err, str):
                return body.get("error_description") or err
        return f"HTTP {resp.status_code}"

    def _fail(self, resp: httpx.Response, prefix: str = "") -> CarrierError:
        return CarrierError(
            self.code,
            f"{prefix}{self._error_message(resp)}",
            retryable=resp.status_code >= 500 or resp.status_code == 429,
        )

    async def _token(self, force: bool = False) -> str:
        key = (self.environment, self.client_id)
        cached = _tokens.get(key)
        if cached and not force and cached[1] > time.time() + 60:
            return cached[0]
        client = await self._client()
        form = {
            "grant_type": "client_credentials",
            "client_id": self.client_id,
            "client_secret": self.client_secret,
        }
        try:
            resp = await client.post(f"{self.host}/oauth2/v3/token", data=form)
            if resp.status_code in (400, 415) and "client" not in self._error_message(resp).lower():
                # USPS's own examples send JSON; accept either.
                resp = await client.post(f"{self.host}/oauth2/v3/token", json=form)
        except httpx.HTTPError as exc:
            raise CarrierError(self.code, f"Can't reach USPS: {exc}", retryable=True) from exc
        if resp.status_code != 200:
            raise self._fail(resp, "USPS rejected the credentials: ")
        body = resp.json()
        token = body["access_token"]
        _tokens[key] = (token, time.time() + int(body.get("expires_in", 3600)))
        return token

    async def _payment_token(self, force: bool = False) -> str:
        key = (self.environment, self.client_id, self.crid)
        cached = _payment_tokens.get(key)
        if cached and not force and cached[1] > time.time():
            return cached[0]
        role = {
            "CRID": self.crid,
            "MID": self.mid,
            "manifestMID": self.manifest_mid,
            "accountType": "EPS",
            "accountNumber": self.account_number,
        }
        data = await self._call(
            "POST",
            "/payments/v3/payment-authorization",
            json={"roles": [{"roleName": "PAYER", **role}, {"roleName": "LABEL_OWNER", **role}]},
        )
        token = data.get("paymentAuthorizationToken")
        if not token:
            raise CarrierError(self.code, "USPS didn't authorize payments for this EPS account")
        _payment_tokens[key] = (token, time.time() + PAYMENT_TOKEN_SECONDS)
        return token

    async def _request(
        self,
        method: str,
        path: str,
        *,
        json: dict | None = None,
        params: dict | None = None,
        payment: bool = False,
    ) -> httpx.Response:
        client = await self._client()
        for attempt in (1, 2):
            headers = {"Authorization": f"Bearer {await self._token(force=attempt == 2)}"}
            if payment:
                headers["X-Payment-Authorization-Token"] = await self._payment_token(
                    force=attempt == 2
                )
            try:
                resp = await client.request(
                    method, f"{self.host}{path}", json=json, params=params, headers=headers
                )
            except httpx.HTTPError as exc:
                raise CarrierError(self.code, f"Can't reach USPS: {exc}", retryable=True) from exc
            if resp.status_code == 401 and attempt == 1:
                continue  # a token expired early: fetch new ones once
            if resp.status_code >= 400:
                raise self._fail(resp)
            return resp
        raise CarrierError(self.code, "USPS rejected the access token")

    async def _call(self, method: str, path: str, **kwargs: Any) -> dict:
        resp = await self._request(method, path, **kwargs)
        return resp.json() if resp.content else {}

    @staticmethod
    def _domestic(request: RateRequest) -> bool:
        return (request.destination.country or "US").upper() in DOMESTIC

    @staticmethod
    def _from_us(request: RateRequest) -> bool:
        return (request.origin.country or "US").upper() == "US"

    # ------------------------------------------------------------ CarrierAdapter

    async def verify(self) -> None:
        await self._token(force=True)
        await self._payment_token(force=True)  # checks the CRID, MIDs and EPS account too

    async def rate(self, request: RateRequest) -> list[RateQuote]:
        if not self._from_us(request):
            return []  # USPS only ships from the US
        if not self._domestic(request):
            return await self._international_rates(request)
        parcel = request.parcels[0]
        package: dict[str, Any] = {
            "weight": round(max(sum(p.weight_lb for p in request.parcels), 0.1), 2),
            "mailClass": "ALL",
            "mailingDate": _mailing_date(request),
        }
        if parcel.length_in and parcel.width_in and parcel.height_in:
            package |= {
                "length": parcel.length_in,
                "width": parcel.width_in,
                "height": parcel.height_in,
            }
        body = {
            "pricingOptions": [
                {
                    "priceType": "COMMERCIAL",
                    "paymentAccount": {"accountType": "EPS", "accountNumber": self.account_number},
                }
            ],
            "originZIPCode": _zip(request.origin.postal_code)[0],
            "destinationZIPCode": _zip(request.destination.postal_code)[0],
            "destinationEntryFacilityType": "NONE",
            "packageDescription": package,
            "shippingFilter": "PRICE",
        }
        data = await self._call("POST", "/shipments/v3/options/search", json=body)
        best: dict[str, RateQuote] = {}
        for pricing in data.get("pricingOptions") or []:
            for shipping in pricing.get("shippingOptions") or []:
                for option in shipping.get("rateOptions") or []:
                    rates = option.get("rates") or [{}]
                    first = rates[0]
                    mail_class = first.get("mailClass") or shipping.get("mailClass") or ""
                    total = option.get("totalPrice", option.get("totalBasePrice"))
                    if not mail_class or total in (None, ""):
                        continue
                    code = "|".join(
                        [
                            mail_class,
                            first.get("rateIndicator") or "SP",
                            first.get("processingCategory") or "MACHINABLE",
                        ]
                    )
                    quote = RateQuote(
                        carrier=self.code,
                        service=SERVICES.get(mail_class)
                        or first.get("productName")
                        or service_name(code),
                        service_code=code,
                        amount=Decimal(str(total)),
                        currency="USD",
                        transit_days=_days(option.get("commitment")),
                        quote_id=f"usps_{mail_class}_{uuid.uuid4().hex[:8]}",
                    )
                    # One quote per mail class: the cheapest way USPS offered it.
                    if mail_class not in best or quote.amount < best[mail_class].amount:
                        best[mail_class] = quote
        return list(best.values())

    async def _international_rates(self, request: RateRequest) -> list[RateQuote]:
        weight = round(max(sum(p.weight_lb for p in request.parcels), 0.1), 2)
        parcel = request.parcels[0]
        base: dict[str, Any] = {
            "originZIPCode": _zip(request.origin.postal_code)[0],
            "foreignPostalCode": request.destination.postal_code,
            "destinationCountryCode": (request.destination.country or "").upper(),
            "weight": weight,
            "length": parcel.length_in or 1,
            "width": parcel.width_in or 1,
            "height": parcel.height_in or 1,
            "priceType": "COMMERCIAL",
            "mailingDate": _mailing_date(request),
            "accountType": "EPS",
            "accountNumber": self.account_number,
        }
        if request.customs:
            base["itemValue"] = float(request.customs.total_value)
        classes = [
            c
            for c in INTERNATIONAL_CLASSES
            if not (c.startswith("FIRST-CLASS") and weight > FIRST_CLASS_MAX_LB)
        ]

        async def one(mail_class: str) -> RateQuote | CarrierError | None:
            try:
                data = await self._call(
                    "POST",
                    "/international-prices/v3/total-rates/search",
                    json=base | {"mailClass": mail_class},
                )
            except CarrierError as exc:
                return exc
            best: RateQuote | None = None
            for option in _rate_options(data):
                total = option.get("totalPrice", option.get("totalBasePrice"))
                if total in (None, ""):
                    continue
                first = (option.get("rates") or [{}])[0]
                code = "|".join(
                    [
                        mail_class,
                        first.get("rateIndicator") or "SP",
                        first.get("processingCategory") or "NON_MACHINABLE",
                    ]
                )
                quote = RateQuote(
                    carrier=self.code,
                    service=SERVICES.get(mail_class, service_name(code)),
                    service_code=code,
                    amount=Decimal(str(total)),
                    currency="USD",
                    transit_days=_days(option.get("commitment")),
                    quote_id=f"usps_{mail_class}_{uuid.uuid4().hex[:8]}",
                )
                if best is None or quote.amount < best.amount:
                    best = quote
            return best  # None: USPS offers no price for this class on this route

        results = await asyncio.gather(*(one(c) for c in classes))
        quotes = [r for r in results if isinstance(r, RateQuote)]
        errors = [r for r in results if isinstance(r, CarrierError)]
        if not quotes and errors:
            raise errors[0]  # report why, rather than a silent empty list
        return quotes

    async def _international_label(
        self, service_code: str, request: RateRequest, label_format: str
    ) -> LabelResult:
        customs = request.customs
        if customs is None:
            raise CarrierError(self.code, "International USPS labels need a customs declaration")
        mail_class, rate_indicator, category = (service_code.split("|") + ["SP", "NON_MACHINABLE"])[
            :3
        ]
        zpl = label_format == "ZPL"
        parcel = request.parcels[0]
        package: dict[str, Any] = {
            "weightUOM": "lb",
            "weight": round(max(sum(p.weight_lb for p in request.parcels), 0.1), 2),
            "dimensionsUOM": "in",
            "length": parcel.length_in or 1,
            "width": parcel.width_in or 1,
            "height": parcel.height_in or 1,
            "mailClass": mail_class,
            "rateIndicator": rate_indicator,
            "processingCategory": category,
            "destinationEntryFacilityType": "NONE",
            "mailingDate": _mailing_date(request),
            "packageOptions": {"packageValue": float(customs.total_value)},
        }
        if request.reference:
            package["customerReference"] = [
                {"referenceNumber": request.reference[:30], "printReferenceNumber": True}
            ]
        sender = _address(request.origin)
        body = {
            "imageInfo": {"imageType": "ZPL203DPI" if zpl else "PDF", "labelType": "4X6LABEL"},
            "toAddress": _intl_address(request.destination),
            "fromAddress": sender,
            "senderAddress": sender,
            "packageDescription": package,
            "customsForm": _customs_form(customs),
        }
        resp = await self._request(
            "POST", "/international-labels/v3/international-label", json=body, payment=True
        )
        metadata, image = _label_parts(resp)
        tracking = metadata.get("trackingNumber") or metadata.get("internationalTrackingNumber")
        if not image or not tracking:
            raise CarrierError(self.code, "USPS returned no label")
        postage = metadata.get("postage")
        return LabelResult(
            carrier=self.code,
            tracking_number=tracking,
            label_format="ZPL" if zpl else "PDF",
            label_bytes=image,  # USPS prints the customs declaration (CN22/CP72) on the label
            carrier_shipment_id=f"{INTL_PREFIX}{tracking}",
            amount=Decimal(str(postage)) if postage not in (None, "") else None,
            currency="USD",
        )

    async def purchase_label(
        self, service_code: str, request: RateRequest, label_format: str = "PDF"
    ) -> LabelResult:
        if not self._from_us(request):
            raise CarrierError(self.code, "USPS labels must ship from the US")
        if not self._domestic(request):
            return await self._international_label(service_code, request, label_format)
        mail_class, rate_indicator, category = (service_code.split("|") + ["SP", "MACHINABLE"])[:3]
        zpl = label_format == "ZPL"
        parcel = request.parcels[0]
        package: dict[str, Any] = {
            "weightUOM": "lb",
            "weight": round(max(sum(p.weight_lb for p in request.parcels), 0.1), 2),
            "dimensionsUOM": "in",
            "length": parcel.length_in or 1,
            "width": parcel.width_in or 1,
            "height": parcel.height_in or 1,
            "mailClass": mail_class,
            "rateIndicator": rate_indicator,
            "processingCategory": category,
            "destinationEntryFacilityType": "NONE",
            "mailingDate": _mailing_date(request),
        }
        if request.reference:
            package["customerReference"] = [
                {"referenceNumber": request.reference[:30], "printReferenceNumber": True}
            ]
        body = {
            "imageInfo": {
                "imageType": "ZPL203DPI" if zpl else "PDF",
                "labelType": "4X6LABEL",
                "receiptOption": "NONE",
            },
            "toAddress": _address(request.destination),
            "fromAddress": _address(request.origin),
            "packageDescription": package,
        }
        resp = await self._request("POST", "/labels/v3/label", json=body, payment=True)
        metadata, image = _label_parts(resp)
        tracking = metadata.get("trackingNumber", "")
        if not image or not tracking:
            raise CarrierError(self.code, "USPS returned no label")
        postage = metadata.get("postage")
        return LabelResult(
            carrier=self.code,
            tracking_number=tracking,
            label_format="ZPL" if zpl else "PDF",
            label_bytes=image,
            carrier_shipment_id=tracking,
            amount=Decimal(str(postage)) if postage not in (None, "") else None,
            currency="USD",
        )

    async def void_label(self, carrier_shipment_id: str) -> None:
        if carrier_shipment_id.startswith(INTL_PREFIX):
            tracking = carrier_shipment_id.removeprefix(INTL_PREFIX)
            path = f"/international-labels/v3/international-label/{tracking}"
        else:
            path = f"/labels/v3/label/{carrier_shipment_id}"
        await self._request("DELETE", path, payment=True)

    async def track(self, tracking_number: str) -> list[TrackingEvent]:
        data = await self._call(
            "GET", f"/tracking/v3/tracking/{tracking_number}", params={"expand": "DETAIL"}
        )
        events: list[TrackingEvent] = []
        for e in data.get("trackingEvents") or []:
            when = _parse_time(e.get("GMTTimestamp")) or _parse_time(e.get("eventTimestamp"))
            if when is None:
                continue
            description = (e.get("eventType") or "").strip()
            events.append(
                TrackingEvent(
                    tracking_number=tracking_number,
                    carrier_code=event_code(e.get("eventCode", ""), description),
                    description=description,
                    occurred_at=when,
                    city=(e.get("eventCity") or "").title(),
                    region=e.get("eventState") or "",
                )
            )
        events.sort(key=lambda ev: ev.occurred_at)  # USPS lists newest first
        return events


def _mailing_date(request: RateRequest) -> str:
    today = datetime.now(UTC).date()
    day = request.ship_date.date() if request.ship_date else today
    return max(day, today).isoformat()


def _label_parts(resp: httpx.Response) -> tuple[dict[str, Any], bytes]:
    """The label call answers with JSON (labelImage in base64) or multipart/mixed (a JSON
    metadata part plus the label file). Returns (labelMetadata, label bytes)."""
    content_type = resp.headers.get("content-type", "")
    if content_type.startswith("multipart/"):
        message = email.message_from_bytes(
            f"Content-Type: {content_type}\r\n\r\n".encode() + resp.content,
            policy=email.policy.HTTP,
        )
        metadata: dict[str, Any] = {}
        image = b""
        for part in message.iter_parts():
            payload = part.get_payload(decode=True) or b""
            if part.get_content_type() == "application/json":
                parsed = jsonlib.loads(payload)
                metadata = parsed.get("labelMetadata", parsed)
            elif not image:
                image = payload
                if part.get("Content-Transfer-Encoding") is None and _looks_base64(image):
                    image = base64.b64decode(image)
        return metadata, image
    body = resp.json()
    image_b64 = body.get("labelImage") or ""
    return body.get("labelMetadata") or {}, base64.b64decode(image_b64) if image_b64 else b""


def _looks_base64(data: bytes) -> bool:
    return (
        bool(data)
        and not data.startswith((b"%PDF", b"^XA", b"\x00"))
        and re.fullmatch(rb"[A-Za-z0-9+/=\r\n]+", data[:200]) is not None
    )
