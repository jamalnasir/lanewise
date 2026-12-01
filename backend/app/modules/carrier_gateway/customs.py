"""When a shipment needs a customs declaration, and how Lanewise's contents types map to the
values each carrier expects."""

from app.modules.carrier_gateway.base import Address

CONTENTS_TYPES = ("merchandise", "gift", "sample", "documents", "returned_goods", "repair")

# Customs territories whose internal shipments need no declaration.
EU = frozenset(
    "AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK".split()
)
UNIONS = (EU, frozenset({"US", "PR"}))


def needs_customs_between(origin_country: str, destination_country: str) -> bool:
    a, b = (origin_country or "US").upper(), (destination_country or "US").upper()
    if a == b:
        return False
    return not any(a in union and b in union for union in UNIONS)


def needs_customs(origin: Address, destination: Address) -> bool:
    return needs_customs_between(origin.country, destination.country)
