"""Autonomy levels, capabilities and guardrails for the agents.

Each capability is one kind of suggestion an agent makes. Its effective level is the agent's
own choice (or the workspace default), capped by the workspace maximum for that capability,
which is in turn capped by what Lanewise allows for it at all:

- observe: the suggestion is posted as information only, with no action to approve.
- recommend / draft / approve_first: the suggestion waits for a person's approval.
- autonomous: the agent approves its own suggestion right away (service.approve, with the
  agent as the actor). Only for reversible, low-risk kinds; see CAPABILITIES[...]["hard_max"].

Guardrails are the thresholds the finders in agents.py use. Each has a switch and a value
("switch" guardrails only have the switch); `help` says what the switch does when off.
"""

import re
from datetime import datetime, time
from typing import Any

from app.modules.ai.models import AISettings

LEVELS = ["observe", "recommend", "draft", "approve_first", "autonomous"]
LEVEL_INFO: list[dict[str, str]] = [
    {
        "id": "observe",
        "label": "Observe",
        "description": "Watches and posts what it sees as information. Never proposes an action.",
    },
    {
        "id": "recommend",
        "label": "Recommend",
        "description": "Says what it would do and why. A person decides and approves.",
    },
    {
        "id": "draft",
        "label": "Draft",
        "description": "Prepares the action, such as the driver and truck or the email text, "
        "for a person to review and edit.",
    },
    {
        "id": "approve_first",
        "label": "Approve first",
        "description": "Has the action ready to carry out and waits for one click from the "
        "approver.",
    },
    {
        "id": "autonomous",
        "label": "Autonomous",
        "description": "Carries the action out on its own and logs it. Only for low-risk, "
        "reversible actions.",
    },
]
DEFAULT_LEVEL = "approve_first"

# kind -> agent, text, the highest level Lanewise allows, and the recommended workspace max.
CAPABILITIES: dict[str, dict[str, Any]] = {
    "assign_driver": {
        "agent": "dispatch",
        "label": "Assign drivers to loads",
        "description": "Picks an available driver and truck for a load with no driver.",
        "hard_max": "approve_first",  # affects a person's day; always a person's call
        "recommended_max": "approve_first",
        "info_only": False,
    },
    "email_customer": {
        "agent": "customer",
        "label": "Email customers about delays",
        "description": "Writes an update when a load runs late or a delivery fails.",
        "hard_max": "approve_first",  # an email can't be unsent
        "recommended_max": "approve_first",
        "info_only": False,
    },
    "vehicle_in_shop": {
        "agent": "fleet",
        "label": "Book trucks into the shop",
        "description": "Marks a truck in the shop when service is due, so dispatch skips it.",
        "hard_max": "autonomous",  # reversible; never while the truck is on a load
        "recommended_max": "approve_first",
        "info_only": False,
    },
    "driver_document": {
        "agent": "fleet",
        "label": "Driver document reminders",
        "description": "Flags a licence or medical card that is expiring or expired.",
        "hard_max": "autonomous",  # a reminder: nothing changes
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "low_fuel": {
        "agent": "fleet",
        "label": "Low fuel alerts",
        "description": "Flags an in-service truck whose last reported fuel level is low.",
        "hard_max": "autonomous",
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "briefing": {
        "agent": "briefing",
        "label": "Operations briefing",
        "description": "Summarises the open exceptions and what to handle first.",
        "hard_max": "autonomous",
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "daily_report": {
        "agent": "briefing",
        "label": "Daily on-time report",
        "description": "Once a day: yesterday's deliveries, on-time rate against the 7-day "
        "average, and the lanes that ran late.",
        "hard_max": "autonomous",  # information only
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "resequence_route": {
        "agent": "route",
        "label": "Re-order route stops",
        "description": "Applies a faster stop order to a planned route that hasn't left yet.",
        "hard_max": "autonomous",  # reversible: the plan can be re-edited before it leaves
        "recommended_max": "approve_first",
        "info_only": False,
    },
    "rebook_delivery": {
        "agent": "exception",
        "label": "Rebook failed deliveries",
        "description": "Moves a failed delivery to the next operating day, same time of day.",
        "hard_max": "approve_first",  # affects a customer's day; always a person's call
        "recommended_max": "approve_first",
        "info_only": False,
    },
    "escalate_exception": {
        "agent": "exception",
        "label": "Escalate critical exceptions",
        "description": "Posts a critical exception that has stayed open too long.",
        "hard_max": "autonomous",  # information only
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "low_stock": {
        "agent": "stock",
        "label": "Low stock alerts",
        "description": "Flags a product at or below its low-stock level.",
        "hard_max": "autonomous",
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "start_cycle_count": {
        "agent": "stock",
        "label": "Start cycle counts",
        "description": "Starts a count of the bins that are due in a warehouse.",
        "hard_max": "autonomous",  # a count can be cancelled; nothing changes until completed
        "recommended_max": "approve_first",
        "info_only": False,
    },
    "stale_pick": {
        "agent": "stock",
        "label": "Waiting pick lists",
        "description": "Flags a pick list nobody has finished picking.",
        "hard_max": "autonomous",
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "review_return": {
        "agent": "returns",
        "label": "Approve clear returns",
        "description": "Approves a return the team caused (damaged, wrong item, not as "
        "described) inside the return window. The label is still bought by a person.",
        "hard_max": "approve_first",  # a decision the buyer is told about
        "recommended_max": "approve_first",
        "info_only": False,
    },
    "return_not_received": {
        "agent": "returns",
        "label": "Returns not received",
        "description": "Flags a return whose label went out but which hasn't arrived.",
        "hard_max": "autonomous",
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "unshipped_orders": {
        "agent": "orders",
        "label": "Late store orders",
        "description": "Flags store orders waiting too long to ship.",
        "hard_max": "autonomous",
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "retry_fulfillment": {
        "agent": "orders",
        "label": "Retry store tracking updates",
        "description": "Sends a tracking number a store rejected to the store again.",
        "hard_max": "autonomous",  # a retry of what already should have happened
        "recommended_max": "approve_first",
        "info_only": False,
    },
    "store_sync_error": {
        "agent": "orders",
        "label": "Store sync errors",
        "description": "Flags a connected store whose last sync failed.",
        "hard_max": "autonomous",
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "temperature_excursion": {
        "agent": "coldchain",
        "label": "Temperature alerts",
        "description": "Flags a live load reading outside its temperature range.",
        "hard_max": "autonomous",
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "cold_chain_email": {
        "agent": "coldchain",
        "label": "Email customers about temperature",
        "description": "Writes to the customer when an excursion lasts.",
        "hard_max": "approve_first",  # an email can't be unsent
        "recommended_max": "approve_first",
        "info_only": False,
    },
    "sensor_issue": {
        "agent": "coldchain",
        "label": "Sensor problems",
        "description": "Flags a sensor on a live load that is offline or low on battery.",
        "hard_max": "autonomous",
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "reply_message": {
        "agent": "inbox",
        "label": "Reply to customer emails",
        "description": "Drafts a reply to a customer email nobody has answered.",
        "hard_max": "approve_first",  # an email can't be unsent
        "recommended_max": "approve_first",
        "info_only": False,
    },
    "contract_renewal": {
        "agent": "account",
        "label": "Contract renewals",
        "description": "Flags a customer contract renewing soon.",
        "hard_max": "autonomous",
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "account_at_risk": {
        "agent": "account",
        "label": "Accounts at risk",
        "description": "Flags a customer with a low health score or a sharp drop in loads.",
        "hard_max": "autonomous",
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "low_credit": {
        "agent": "credit",
        "label": "Low credit warnings",
        "description": "Warns before the prepaid Lanewise credit runs out. Never adds credit.",
        "hard_max": "autonomous",
        "recommended_max": "autonomous",
        "info_only": True,
    },
    "customs_missing": {
        "agent": "customs",
        "label": "Missing customs paperwork",
        "description": "Flags a cross-border load with no declaration or missing HS codes.",
        "hard_max": "autonomous",
        "recommended_max": "autonomous",
        "info_only": True,
    },
}

# Who approves: one approver (and an optional backup) per area.
# Route re-orders and rebooked deliveries are dispatch's work, so they share its approver.
AREAS: dict[str, str] = {
    "dispatch": "Dispatch, routes and rebookings",
    "customer": "Customer messages",
    "fleet": "Fleet",
}
AREA_BY_AGENT = {
    "dispatch": "dispatch",
    "customer": "customer",
    "fleet": "fleet",
    "route": "dispatch",
    "exception": "dispatch",
    # Emails to customers share the customer messages approver.
    "coldchain": "customer",
    "inbox": "customer",
}

TIME_RANGE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$")

GUARDRAILS: dict[str, list[dict[str, Any]]] = {
    "dispatch": [
        {
            "key": "lookahead_hours",
            "label": "Look ahead for unassigned pickups",
            "help": "Only loads picking up within this many hours. Off: every booked load "
            "without a driver.",
            "kind": "number",
            "unit": "h",
            "enabled": True,
            "value": 24,
            "min": 1,
            "max": 168,
        },
        {
            "key": "min_lead_hours",
            "label": "Minimum notice before pickup",
            "help": "Skip loads picking up sooner than this; they need a person now. Off: "
            "loads that are already due are included.",
            "kind": "number",
            "unit": "h",
            "enabled": False,
            "value": 1,
            "min": 0,
            "max": 48,
        },
    ],
    "customer": [
        {
            "key": "quiet_hours",
            "label": "Quiet hours",
            "help": "No customer emails are drafted or sent between these times, company time.",
            "kind": "time_range",
            "unit": "",
            "enabled": False,
            "value": "20:00-07:00",
        },
        {
            "key": "late_minutes",
            "label": "Lateness before emailing",
            "help": "Draft an update once a load is at least this late. Off: only failed "
            "deliveries.",
            "kind": "number",
            "unit": "min",
            "enabled": True,
            "value": 30,
            "min": 5,
            "max": 600,
        },
    ],
    "fleet": [
        {
            "key": "service_days",
            "label": "Service date within",
            "help": "Suggest booking a truck in when its service date is this close. Off: "
            "service dates are ignored.",
            "kind": "number",
            "unit": "days",
            "enabled": True,
            "value": 3,
            "min": 0,
            "max": 60,
        },
        {
            "key": "service_miles",
            "label": "Service mileage within",
            "help": "Suggest booking a truck in when it is this close to its service "
            "mileage. Off: mileage is ignored.",
            "kind": "number",
            "unit": "mi",
            "enabled": True,
            "value": 250,
            "min": 0,
            "max": 5000,
        },
        {
            "key": "document_days",
            "label": "Driver document warning",
            "help": "Remind about a licence or medical card expiring this soon. Off: only "
            "expired documents.",
            "kind": "number",
            "unit": "days",
            "enabled": True,
            "value": 14,
            "min": 1,
            "max": 90,
        },
        {
            "key": "low_fuel_pct",
            "label": "Low fuel alert below",
            "help": "Alert when an in-service truck's last reported fuel level is below "
            "this. Off: no fuel alerts.",
            "kind": "number",
            "unit": "%",
            "enabled": True,
            "value": 15,
            "min": 1,
            "max": 60,
        },
    ],
    "route": [
        {
            "key": "min_saving_minutes",
            "label": "Minimum time saved",
            "help": "Only propose a new order that saves at least this much drive time (or "
            "gets a late stop into its window). Off: any saving of a minute or more.",
            "kind": "number",
            "unit": "min",
            "enabled": True,
            "value": 10,
            "min": 1,
            "max": 240,
        },
        {
            "key": "keep_windows",
            "label": "Never move a stop outside its window",
            "help": "Skip a new order that would make a stop late that is on time now. Off: "
            "a faster order may make some stops late.",
            "kind": "switch",
            "unit": "",
            "enabled": True,
            "value": 1,
            "min": 0,
            "max": 1,
        },
    ],
    "exception": [
        {
            "key": "escalate_minutes",
            "label": "Escalate critical exceptions after",
            "help": "Post a critical exception once it has been open this long. Off: post "
            "critical exceptions as soon as they appear.",
            "kind": "number",
            "unit": "min",
            "enabled": True,
            "value": 30,
            "min": 5,
            "max": 1440,
        },
        {
            "key": "rebook_days",
            "label": "Rebook to",
            "help": "Propose the new delivery this many operating days ahead, same time of "
            "day. Off: the next operating day.",
            "kind": "number",
            "unit": "business days",
            "enabled": True,
            "value": 1,
            "min": 1,
            "max": 10,
        },
    ],
    "briefing": [
        {
            "key": "min_exceptions",
            "label": "Minimum open exceptions",
            "help": "Only write a briefing when at least this many exceptions are open. "
            "Off: any open exception.",
            "kind": "number",
            "unit": "",
            "enabled": True,
            "value": 1,
            "min": 1,
            "max": 50,
        },
    ],
    "stock": [
        {
            "key": "min_due_bins",
            "label": "Bins due before proposing a count",
            "help": "Propose a cycle count once at least this many bins in a warehouse are "
            "due. Off: any due bin.",
            "kind": "number",
            "unit": "bins",
            "enabled": True,
            "value": 10,
            "min": 1,
            "max": 200,
        },
        {
            "key": "stale_pick_hours",
            "label": "Pick list waiting",
            "help": "Flag a pick list not finished this long after it was made. Off: pick "
            "lists aren't watched.",
            "kind": "number",
            "unit": "h",
            "enabled": True,
            "value": 8,
            "min": 1,
            "max": 168,
        },
    ],
    "returns": [
        {
            "key": "review_hours",
            "label": "Return waiting for a decision",
            "help": "Flag a return request once it has waited this long. Off: as soon as "
            "it arrives.",
            "kind": "number",
            "unit": "h",
            "enabled": True,
            "value": 24,
            "min": 1,
            "max": 336,
        },
        {
            "key": "not_received_days",
            "label": "Return not back after",
            "help": "Flag a return this many days after its label went out. Off: not watched.",
            "kind": "number",
            "unit": "days",
            "enabled": True,
            "value": 14,
            "min": 1,
            "max": 90,
        },
    ],
    "orders": [
        {
            "key": "unshipped_hours",
            "label": "Order waiting to ship",
            "help": "Flag store orders not shipped this long after they were placed. Off: "
            "not watched.",
            "kind": "number",
            "unit": "h",
            "enabled": True,
            "value": 48,
            "min": 1,
            "max": 720,
        },
    ],
    "coldchain": [
        {
            "key": "email_after_minutes",
            "label": "Email the customer after",
            "help": "Draft a note to the customer once a load has been out of range this "
            "long. Off: no customer emails.",
            "kind": "number",
            "unit": "min",
            "enabled": True,
            "value": 30,
            "min": 5,
            "max": 1440,
        },
    ],
    "inbox": [
        {
            "key": "reply_after_minutes",
            "label": "Draft a reply after",
            "help": "Draft a reply once a customer email has waited this long. Off: as soon "
            "as it arrives.",
            "kind": "number",
            "unit": "min",
            "enabled": True,
            "value": 60,
            "min": 5,
            "max": 2880,
        },
    ],
    "account": [
        {
            "key": "renewal_days",
            "label": "Contract renews within",
            "help": "Flag contracts renewing this soon. Off: renewals aren't watched.",
            "kind": "number",
            "unit": "days",
            "enabled": True,
            "value": 30,
            "min": 1,
            "max": 180,
        },
        {
            "key": "health_below",
            "label": "Health score below",
            "help": "Flag customers whose health score is below this. Off: scores are ignored.",
            "kind": "number",
            "unit": "",
            "enabled": True,
            "value": 50,
            "min": 1,
            "max": 100,
        },
        {
            "key": "volume_drop_pct",
            "label": "Drop in loads",
            "help": "Flag customers whose loads in the last 30 days fell this much against "
            "the 30 before (at least 5 then). Off: volume isn't watched.",
            "kind": "number",
            "unit": "%",
            "enabled": True,
            "value": 40,
            "min": 10,
            "max": 100,
        },
    ],
    "credit": [
        {
            "key": "days_left",
            "label": "Warn when credit lasts",
            "help": "Warn when the credit would run out within this many days at the last 14 "
            "days' rate. Off: only below the billing alert level.",
            "kind": "number",
            "unit": "days",
            "enabled": True,
            "value": 7,
            "min": 1,
            "max": 60,
        },
    ],
    "customs": [
        {
            "key": "lookahead_hours",
            "label": "Look ahead for pickups",
            "help": "Check loads picking up within this many hours. Off: every cross-border "
            "load not picked up yet.",
            "kind": "number",
            "unit": "h",
            "enabled": True,
            "value": 72,
            "min": 1,
            "max": 336,
        },
    ],
}


def rank(level: str) -> int:
    return LEVELS.index(level) if level in LEVELS else LEVELS.index(DEFAULT_LEVEL)


def lowest(*levels: str) -> str:
    return LEVELS[min(rank(x) for x in levels)]


def kinds_for(agent: str) -> list[str]:
    return [k for k, c in CAPABILITIES.items() if c["agent"] == agent]


def org_max(row: AISettings, kind: str) -> str:
    cap = CAPABILITIES[kind]
    chosen = (row.capability_max or {}).get(kind) or cap["recommended_max"]
    return lowest(chosen, cap["hard_max"])


def agent_levels(row: AISettings, agent: str) -> dict[str, str]:
    return dict(((row.agents or {}).get(agent) or {}).get("levels") or {})


def chosen_level(row: AISettings, agent: str, kind: str) -> str:
    """What the agent is set to (or the workspace default), before the caps."""
    return agent_levels(row, agent).get(kind) or row.default_level or DEFAULT_LEVEL


def effective_level(row: AISettings, kind: str) -> str:
    cap = CAPABILITIES.get(kind)
    if cap is None:
        return DEFAULT_LEVEL
    return lowest(chosen_level(row, cap["agent"], kind), org_max(row, kind))


def agent_max_level(row: AISettings, agent: str) -> str:
    kinds = kinds_for(agent)
    if not kinds:
        return DEFAULT_LEVEL
    return LEVELS[max(rank(effective_level(row, k)) for k in kinds)]


def guardrail(row: AISettings | None, agent: str, key: str) -> tuple[bool, Any]:
    """(on, value); the defaults when there are no settings yet."""
    spec = next(g for g in GUARDRAILS[agent] if g["key"] == key)
    agents = (row.agents if row is not None else None) or {}
    saved = ((agents.get(agent) or {}).get("guardrails") or {}).get(key) or {}
    return bool(saved.get("enabled", spec["enabled"])), saved.get("value", spec["value"])


def guardrails_out(row: AISettings, agent: str) -> list[dict[str, Any]]:
    out = []
    for spec in GUARDRAILS.get(agent, []):
        enabled, value = guardrail(row, agent, spec["key"])
        out.append({**spec, "enabled": enabled, "value": str(value), "default": str(spec["value"])})
    return out


def validate_guardrail(agent: str, key: str, value: Any) -> Any:
    """The value in its stored type; raises ValueError with a readable message."""
    spec = next((g for g in GUARDRAILS.get(agent, []) if g["key"] == key), None)
    if spec is None:
        raise ValueError(f"Unknown guardrail {key}")
    if spec["kind"] == "switch":
        return 1  # only the on/off switch matters
    if spec["kind"] == "time_range":
        text = str(value).replace(" ", "").replace("–", "-")
        if not TIME_RANGE.match(text):
            raise ValueError(f"{spec['label']}: use HH:MM-HH:MM, e.g. 20:00-07:00")
        return text
    try:
        n = int(float(value))
    except (TypeError, ValueError):
        raise ValueError(f"{spec['label']} must be a number") from None
    if not spec["min"] <= n <= spec["max"]:
        raise ValueError(f"{spec['label']} must be between {spec['min']} and {spec['max']}")
    return n


def _hm(value: str) -> time:
    h, _, m = value.partition(":")
    return time(int(h or 0) % 24, int(m or 0) % 60)


def in_time_range(value: str, local: datetime) -> bool:
    start_s, _, end_s = str(value).partition("-")
    start, end, now = _hm(start_s), _hm(end_s), local.time()
    if start == end:
        return False
    return start <= now < end if start < end else now >= start or now < end


def approver_ids(row: AISettings, area: str | None) -> list[str]:
    if not area:
        return []
    conf = (row.approvers or {}).get(area) or {}
    return [x for x in (conf.get("user_id"), conf.get("backup_id")) if x]
