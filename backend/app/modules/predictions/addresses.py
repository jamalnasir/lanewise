"""Checking a delivery address against the company's own delivery history, before a label is
bought. Every finding says what in the history it's based on, and a suggested fix comes only
from addresses the company has actually delivered to.

Checks:
  zip_city     this ZIP was delivered to under another city or state, several times
  missing_zip  no ZIP, where the city has one it's always delivered with
  missing_unit other deliveries to this street address had a unit (apartment, suite) and this
               one has none
  failed       earlier deliveries to this address failed
  near_match   the street looks like a typo of an address delivered to before, in this ZIP
"""

import difflib
import re
import uuid
from collections import Counter, defaultdict
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.shipments.models import Shipment, ShipmentStatus

UNIT = re.compile(
    r"\b(apt|apartment|unit|ste|suite|fl|floor|rm|room|bldg|building)\b\.?\s*\S+|#\s*\S+", re.I
)
ABBREVIATIONS = {
    "street": "st",
    "avenue": "ave",
    "boulevard": "blvd",
    "road": "rd",
    "drive": "dr",
    "lane": "ln",
    "court": "ct",
    "place": "pl",
    "parkway": "pkwy",
    "highway": "hwy",
    "north": "n",
    "south": "s",
    "east": "e",
    "west": "w",
    "suite": "ste",
    "apartment": "apt",
}
MIN_EVIDENCE = 2  # deliveries a finding needs behind it


def norm(text: str) -> str:
    t = re.sub(r"[^\w\s#]", " ", (text or "").lower())
    return " ".join(ABBREVIATIONS.get(w, w) for w in t.split())


def street_only(line: str) -> str:
    """The street part of a line, without any unit: '500 j st apt 4' -> '500 j st'."""
    return " ".join(UNIT.sub(" ", norm(line)).split())


def has_unit(*lines: str) -> bool:
    return any(UNIT.search(norm(x)) for x in lines if x)


@dataclass
class Finding:
    code: str
    severity: str  # "warn" | "bad"
    message: str
    suggestion: dict[str, str] = field(default_factory=dict)  # fields to change, e.g. {"city": ...}


@dataclass
class AddressCheck:
    findings: list[Finding]
    delivered_here: int  # earlier deliveries to this street address
    failed_here: int

    @property
    def risk(self) -> str:
        if any(f.severity == "bad" for f in self.findings):
            return "high"
        return "medium" if self.findings else "low"


async def _history(
    session: AsyncSession, t: uuid.UUID, exclude: uuid.UUID | None
) -> list[Shipment]:
    q = select(Shipment).where(
        Shipment.tenant_id == t,
        Shipment.status.in_([ShipmentStatus.DELIVERED, ShipmentStatus.FAILED]),
    )
    if exclude is not None:
        q = q.where(Shipment.id != exclude)
    return list(await session.scalars(q))


async def check(
    session: AsyncSession,
    t: uuid.UUID,
    *,
    line1: str,
    line2: str = "",
    city: str,
    region: str,
    postal_code: str,
    country: str = "US",
    exclude_shipment_id: uuid.UUID | None = None,
) -> AddressCheck:
    past = await _history(session, t, exclude_shipment_id)
    ok = [s for s in past if s.status == ShipmentStatus.DELIVERED]
    findings: list[Finding] = []
    zip_ = (postal_code or "").strip().upper()
    city_n, region_n = norm(city), norm(region)

    # ZIP <-> city and state, from where this ZIP was actually delivered
    places = Counter(
        (s.destination_city.strip(), s.destination_region.strip())
        for s in ok
        if s.destination_postal_code.strip().upper() == zip_ and zip_
    )
    if places:
        (best_city, best_region), n = places.most_common(1)[0]
        if n >= MIN_EVIDENCE and (norm(best_city), norm(best_region)) != (city_n, region_n):
            findings.append(
                Finding(
                    "zip_city",
                    "warn",
                    f"ZIP {zip_} has been delivered to as {best_city}, {best_region} "
                    f"{n} time{'s' if n != 1 else ''}, not {city}, {region}.",
                    {"city": best_city, "region": best_region},
                )
            )
    if not zip_ and city_n:
        zips = Counter(
            s.destination_postal_code.strip()
            for s in ok
            if norm(s.destination_city) == city_n
            and norm(s.destination_region) == region_n
            and s.destination_postal_code.strip()
        )
        if zips:
            z, n = zips.most_common(1)[0]
            if n >= MIN_EVIDENCE:
                findings.append(
                    Finding(
                        "missing_zip",
                        "warn",
                        f"No ZIP. Deliveries to {city} used {z} ({n} times).",
                        {"postal_code": z},
                    )
                )

    # the same street address, with or without units
    street = street_only(line1)
    same = [
        s
        for s in past
        if street
        and street_only(s.destination_line1) == street
        and (not zip_ or s.destination_postal_code.strip().upper() == zip_)
    ]
    delivered = [s for s in same if s.status == ShipmentStatus.DELIVERED]
    failed = [s for s in same if s.status == ShipmentStatus.FAILED]
    units = {
        UNIT.search(norm(s.destination_line1)).group(0)
        for s in delivered
        if UNIT.search(norm(s.destination_line1))
    }
    if len(units) >= MIN_EVIDENCE and not has_unit(line1, line2):
        examples = ", ".join(sorted(units)[:3])
        findings.append(
            Finding(
                "missing_unit",
                "warn",
                f"Other deliveries to {line1.strip()} had a unit ({examples}); this one has none.",
            )
        )
    if failed:
        word = "deliveries" if len(failed) != 1 else "delivery"
        worked = f" ({len(delivered)} succeeded)" if delivered else ""
        findings.append(
            Finding(
                "failed",
                "bad" if len(failed) >= MIN_EVIDENCE or not delivered else "warn",
                f"{len(failed)} earlier {word} to this address failed{worked}. "
                "Check it with the customer.",
            )
        )

    # a likely typo of a street delivered to before, in the same ZIP (or city)
    if street and not delivered:
        known = Counter(
            s.destination_line1.strip()
            for s in ok
            if (zip_ and s.destination_postal_code.strip().upper() == zip_)
            or (not zip_ and norm(s.destination_city) == city_n)
        )
        by_street: dict[str, list[str]] = defaultdict(list)
        for line in known:
            by_street[street_only(line)].append(line)
        close = difflib.get_close_matches(street, list(by_street), n=1, cutoff=0.85)
        if close and close[0] != street:
            original = max(by_street[close[0]], key=lambda x: known[x])
            n = sum(known[x] for x in by_street[close[0]])
            if n >= MIN_EVIDENCE:
                findings.append(
                    Finding(
                        "near_match",
                        "warn",
                        f"Did you mean {original}? It's been delivered to {n} times in this area.",
                        {"line1": original},
                    )
                )
    return AddressCheck(findings, delivered_here=len(delivered), failed_here=len(failed))
