"""What each workspace role may see and change, by area of the app.

One table for the API and the web app (which asks GET /v1/auth/me for the caller's areas and
hides what they can't use). Owner and Admin have everything. Each area grants a role "edit"
(read and change), "view" (read only) or nothing. A request is checked by its path (the area)
and its method: GET and HEAD need "view", anything else "edit". Paths that belong to no area
(sign-in, the caller's own account, company details, notifications) are left to their own
checks; admin-only settings keep their existing admin checks as well.

This limits people (members by role). API keys keep their own rules: a read key can read and a
write key can change what it always could, so integrations don't break.
"""

import re
from typing import Literal

from app.core.errors import DomainError

Level = Literal["edit", "view"]

OPS = "operations_manager"
DISPATCH = "dispatcher"
CS = "customer_success"
VIEWER = "viewer"
FULL = ("owner", "admin")

# area -> role -> level (Owner and Admin: "edit" everywhere)
AREAS: dict[str, dict[str, Level]] = {
    "overview": {OPS: "edit", DISPATCH: "edit", CS: "edit", VIEWER: "view"},
    "shipments": {OPS: "edit", DISPATCH: "edit", CS: "edit", VIEWER: "view"},
    "dispatch": {OPS: "edit", DISPATCH: "edit"},  # dispatch board, driver assignment, routes
    "tracking": {OPS: "edit", DISPATCH: "edit", CS: "edit", VIEWER: "view"},
    "exceptions": {OPS: "edit", DISPATCH: "edit", CS: "edit", VIEWER: "view"},
    "warehouse": {OPS: "edit", DISPATCH: "edit"},  # store orders and the warehouse
    "returns": {OPS: "edit", DISPATCH: "edit", CS: "edit"},
    "fleet": {OPS: "edit", DISPATCH: "edit"},  # drivers and vehicles
    "customers": {OPS: "edit", DISPATCH: "view", CS: "edit"},
    "inbox": {OPS: "edit", DISPATCH: "edit", CS: "edit"},
    "agents": {OPS: "edit", DISPATCH: "edit", CS: "edit"},
    "analytics": {OPS: "edit", DISPATCH: "edit", CS: "edit", VIEWER: "view"},
    "documents": {OPS: "edit", DISPATCH: "edit", CS: "edit", VIEWER: "view"},
    # Settings pages beyond notifications and your own security.
    "rules": {OPS: "edit"},  # shipping rules
    "sensors": {OPS: "edit", DISPATCH: "view", CS: "view"},  # devices (seen on shipments)
    "settings": {},  # carriers, billing, predictions, audit, API keys, webhooks...
}

READ = {"GET", "HEAD", "OPTIONS"}

# (path pattern, area, reads only), first match wins: more specific patterns first.
_ID = r"[^/]+"
PATHS: list[tuple[re.Pattern[str], str, bool]] = [
    (re.compile(p), area, True)
    for p, area in [
        # A shipment's returns show on its page (shipments); asking for one is returns work.
        (rf"^/v1/shipments/{_ID}/returns\b", "shipments"),
        # The approvers the agents page shows; changing them is an admin setting.
        (r"^/v1/ai/policy$", "agents"),
    ]
] + [
    (re.compile(p), area, False)
    for p, area in [
        # Inside /v1/shipments: driver assignment is dispatch; return requests are returns.
        (rf"^/v1/shipments/{_ID}/assignment\b", "dispatch"),
        (rf"^/v1/shipments/{_ID}/returns\b", "returns"),
        (rf"^/v1/iot/devices/{_ID}/shipment$", "shipments"),  # put a sensor on a load
        (r"^/v1/(shipments|booking-requests|rates|routes)\b", "shipments"),
        (r"^/v1/(dashboard|search)\b", "overview"),
        (r"^/v1/(dispatch|route-plans)\b", "dispatch"),
        (r"^/v1/tracking\b", "tracking"),
        (r"^/v1/(exceptions|exception-rules)\b", "exceptions"),
        (
            r"^/v1/(orders|sales-channels|shopify-stores|products|inventory|pick-lists|"
            r"cycle-counts|warehouses)\b",
            "warehouse",
        ),
        (r"^/v1/returns\b", "returns"),
        (r"^/v1/(drivers|vehicles|vehicle-service)\b", "fleet"),
        (r"^/v1/customers\b", "customers"),
        (r"^/v1/inbox\b", "inbox"),
        (r"^/v1/agents\b", "agents"),
        (r"^/v1/(analytics|reports|feedback)\b", "analytics"),
        (r"^/v1/documents\b", "documents"),
        (r"^/v1/shipping-rules\b", "rules"),
        (r"^/v1/iot\b", "sensors"),
        (r"^/v1/(carrier-accounts|billing|predictions|audit|api-keys|webhooks|ai)\b", "settings"),
    ]
]
ROLE_NAMES = {
    OPS: "Operations Manager",
    DISPATCH: "Dispatcher",
    CS: "Customer Success",
    VIEWER: "Read only",
}
LABELS = {
    "overview": "the overview",
    "shipments": "shipments",
    "dispatch": "dispatch and routes",
    "tracking": "tracking",
    "exceptions": "exceptions",
    "warehouse": "orders and the warehouse",
    "returns": "returns",
    "fleet": "drivers and vehicles",
    "customers": "customers",
    "inbox": "conversations",
    "agents": "the AI agents",
    "analytics": "analytics",
    "documents": "documents",
    "rules": "shipping rules",
    "sensors": "sensors",
    "settings": "these settings",
}


class NotForYourRole(DomainError):
    status_code = 403
    code = "role_not_allowed"


def level(role: str, area: str) -> Level | None:
    if role in FULL:
        return "edit"
    return AREAS.get(area, {}).get(role)


def area_of(path: str, method: str = "GET") -> str | None:
    reading = method.upper() in READ
    for pattern, area, reads_only in PATHS:
        if (reading or not reads_only) and pattern.search(path):
            return area
    return None


def areas_for(role: str) -> dict[str, Level]:
    """Every area the role can use, and how (for the web app's menus)."""
    return {a: lv for a in AREAS if (lv := level(role, a)) is not None}


def check(role: str, method: str, path: str) -> None:
    """403 when the role may not see (or, for a change, edit) the area this path belongs to."""
    area = area_of(path, method)
    if area is None:
        return
    lv = level(role, area)
    if lv == "edit" or (lv == "view" and method.upper() in READ):
        return
    name = ROLE_NAMES.get(role, role)
    what = "change" if lv == "view" else "see"
    raise NotForYourRole(f"Your role ({name}) can't {what} {LABELS.get(area, area)}")
