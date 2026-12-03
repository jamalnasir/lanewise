"""Notifications: what each person hears about, and how.

The worker hands every relayed outbox event to `deliver`, which emails the members who asked
for that kind of event. Quiet hours (in the company's time zone) hold routine emails, and the
digest option bundles them; `flush_digests` sends what was held. `send_daily_briefs` emails
the operations brief once a day at 7:00 company time.

Channels: in-app (the bell) and email are delivered. SMS and push are shown as not connected
until an SMS provider and the mobile apps exist.
"""

import logging
import uuid
from datetime import datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.db import utcnow
from app.core.email import EmailMessage, get_email_sender
from app.core.outbox import OutboxEvent
from app.modules.workspace.models import CompanyProfile, NotificationPreference

log = logging.getLogger(__name__)

CHANNELS = ["in_app", "email", "sms", "push"]
LIVE_CHANNELS = {"in_app", "email"}
EVENTS: list[dict[str, Any]] = [
    {
        "id": "ai_approvals",
        "group": "Needs your decision",
        "label": "AI approval requests",
        "description": "Driver assignments, customer emails and shop bookings the agents propose",
        "routine": True,
        "in_app": True,
        "in_app_locked": True,
    },
    {
        "id": "critical_exceptions",
        "group": "Operations",
        "label": "Critical exceptions",
        "description": "A delivery fails",
        "routine": False,
        "in_app": False,
    },
    {
        "id": "sensor_alerts",
        "group": "Operations",
        "label": "Sensor alerts",
        "description": "A shipment's temperature goes out of range, a sensor on a moving shipment "
        "stops reporting, or a sensor's battery runs low",
        "routine": False,
        "in_app": False,
    },
    {
        "id": "return_requests",
        "group": "Operations",
        "label": "Return requests",
        "description": "A buyer asks to return a parcel",
        "routine": True,
        "in_app": False,
    },
    {
        "id": "orders_imported",
        "group": "Operations",
        "label": "New store orders",
        "description": "Orders imported from your Shopify, WooCommerce and Magento stores",
        "routine": True,
        "in_app": False,
    },
    {
        "id": "operations_brief",
        "group": "Reports",
        "label": "Operations brief",
        "description": "Every day at 7:00 AM, company time",
        "routine": False,
        "in_app": True,
        "in_app_locked": False,
    },
]
EVENT_IDS = [e["id"] for e in EVENTS]
ROUTINE = {e["id"] for e in EVENTS if e["routine"]}
BRIEF_HOUR = 7
DIGEST_EVERY = timedelta(hours=2)

# Email on by default, per role.
ROLE_EMAIL_DEFAULTS: dict[str, set[str]] = {
    "owner": {
        "ai_approvals",
        "critical_exceptions",
        "sensor_alerts",
        "return_requests",
        "operations_brief",
    },
    "admin": {
        "ai_approvals",
        "critical_exceptions",
        "sensor_alerts",
        "return_requests",
        "operations_brief",
    },
    "operations_manager": {
        "ai_approvals",
        "critical_exceptions",
        "sensor_alerts",
        "operations_brief",
    },
    "dispatcher": {"ai_approvals", "critical_exceptions", "sensor_alerts"},
    "customer_success": {"critical_exceptions", "return_requests"},
    "viewer": {"operations_brief"},
}


def role_defaults(role: str) -> dict[str, dict[str, bool]]:
    emails = ROLE_EMAIL_DEFAULTS.get(role, set())
    return {
        e["id"]: {
            "in_app": bool(e["in_app"]),
            "email": e["id"] in emails,
            "sms": False,
            "push": False,
        }
        for e in EVENTS
    }


def effective(pref: NotificationPreference | None, role: str) -> dict[str, dict[str, bool]]:
    out = role_defaults(role)
    for event_id, chans in ((pref.channels if pref else None) or {}).items():
        if event_id in out:
            for ch, on in chans.items():
                if ch in LIVE_CHANNELS:
                    out[event_id][ch] = bool(on)
    for e in EVENTS:  # what can't be changed
        if e.get("in_app_locked"):
            out[e["id"]]["in_app"] = True
        if not e["in_app"]:
            out[e["id"]]["in_app"] = False
    return out


def company_zone(profile: CompanyProfile | None) -> ZoneInfo:
    try:
        return ZoneInfo(profile.time_zone if profile else "UTC")
    except (ZoneInfoNotFoundError, ValueError, OSError):
        return ZoneInfo("UTC")


def _hm(value: str) -> time:
    h, _, m = value.partition(":")
    return time(int(h or 0) % 24, int(m or 0) % 60)


def in_quiet_hours(pref: NotificationPreference, local: datetime) -> bool:
    if not pref.quiet_hours:
        return False
    start, end, now = _hm(pref.quiet_start), _hm(pref.quiet_end), local.time()
    return start <= now < end if start < end else now >= start or now < end


# ---------------------------------------------------------------- event -> notification


def describe(event: OutboxEvent) -> tuple[str, str, str, str] | None:
    """(notification id, subject, text, link path) for events people are told about."""
    p = event.payload or {}
    if event.topic == "agent_suggestion.created" and p.get("needs_approval"):
        return (
            "ai_approvals",
            f"{event.actor_name}: {p.get('title', 'a suggestion')}",
            f"{event.actor_name} suggests: {p.get('title', '')}. "
            "Approve or dismiss it in Lanewise.",
            "/agents",
        )
    if event.topic == "shipment.status_changed" and p.get("to") == "failed":
        return (
            "critical_exceptions",
            f"Delivery failed: {p.get('number', '')}",
            f"The delivery of {p.get('number', 'a shipment')} failed. Arrange a redelivery and "
            "let the customer know.",
            f"/shipments/{event.key}",
        )
    if event.topic == "shipment.temperature_excursion":
        number = p.get("number", "a shipment")
        word = "above" if p.get("direction") == "high" else "below"
        return (
            "sensor_alerts",
            f"Temperature out of range: {number}",
            f"{p.get('device', 'A sensor')} read {p.get('temperature_c', '?')} °C on {number}, "
            f"{word} the {p.get('limit_c', '?')} °C limit. Check the load and the unit.",
            f"/shipments/{event.key}",
        )
    if event.topic == "device.offline":
        number = p.get("number", "")
        return (
            "sensor_alerts",
            f"Sensor offline: {p.get('device', '')}",
            f"{p.get('device', 'A sensor')} on {number or 'a shipment'} hasn't sent a reading "
            f"for {p.get('minutes', '?')} minutes. Check the device or its gateway.",
            f"/shipments/{p['shipment_id']}" if p.get("shipment_id") else "/settings/sensors",
        )
    if event.topic == "device.low_battery":
        number = p.get("number", "")
        when = f" before {number} arrives" if number else " before its next trip"
        return (
            "sensor_alerts",
            f"Low battery: {p.get('device', '')} ({p.get('battery_pct', '?')}%)",
            f"{p.get('device', 'A sensor')} reports {p.get('battery_pct', '?')}% battery. "
            f"Charge or swap it{when}.",
            f"/shipments/{p['shipment_id']}" if p.get("shipment_id") else "/settings/sensors",
        )
    if event.topic == "return.requested":
        return (
            "return_requests",
            f"Return request {p.get('number', '')}",
            f"A return was requested for {p.get('shipment', 'a shipment')}. Review it in Lanewise.",
            "/returns",
        )
    if event.topic == "orders.imported" and p.get("count"):
        n = int(p["count"])
        return (
            "orders_imported",
            f"{n} new store order{'s' if n != 1 else ''}",
            f"{n} new order{'s were' if n != 1 else ' was'} imported from your store.",
            "/orders",
        )
    return None


async def _members(
    control: AsyncSession, tenant_id: uuid.UUID
) -> list[tuple[uuid.UUID, str, str, str]]:
    """(user id, name, email, role) of the company's active members."""
    from app.modules.identity.models import Membership, User

    rows = await control.execute(
        select(User.id, User.name, User.email, Membership.role)
        .join(Membership, Membership.user_id == User.id)
        .where(Membership.tenant_id == tenant_id, User.is_active.is_(True))
    )
    return [(r[0], r[1], r[2], str(r[3])) for r in rows]


async def _prefs(
    session: AsyncSession, tenant_id: uuid.UUID
) -> dict[uuid.UUID, NotificationPreference]:
    rows = await session.scalars(
        select(NotificationPreference).where(NotificationPreference.tenant_id == tenant_id)
    )
    return {p.user_id: p for p in rows}


async def approval_routes(
    session: AsyncSession, tenant_id: uuid.UUID, member_ids: set[str]
) -> dict[str, set[str]]:
    """agent -> the user ids who get its approval requests, for agents whose area has an
    approver (or backup) who is still a member. Other agents notify as before."""
    from app.modules.ai import policy
    from app.modules.ai.models import AISettings

    row = await session.scalar(select(AISettings).where(AISettings.tenant_id == tenant_id))
    if row is None:
        return {}
    out = {}
    for agent, area in policy.AREA_BY_AGENT.items():
        ids = {x for x in policy.approver_ids(row, area) if x in member_ids}
        if ids:
            out[agent] = ids
    return out


def _link(path: str) -> str:
    return get_settings().web_base_url.rstrip("/") + path


async def deliver(
    session: AsyncSession, control: AsyncSession, tenant_id: uuid.UUID, events: list[OutboxEvent]
) -> int:
    """Emails (or queues) notifications for relayed events. Returns emails sent."""
    items = [(e, d) for e in events if (d := describe(e))]
    if not items:
        return 0
    profile = await session.scalar(
        select(CompanyProfile).where(CompanyProfile.tenant_id == tenant_id)
    )
    local = utcnow().astimezone(company_zone(profile))
    prefs = await _prefs(session, tenant_id)
    sender = get_email_sender()
    sent = 0
    members = await _members(control, tenant_id)
    routes = await approval_routes(session, tenant_id, {str(m[0]) for m in members})
    for user_id, _name, email, role in members:
        pref = prefs.get(user_id)
        wanted = effective(pref, role)
        for event, (nid, subject, text, path) in items:
            if not wanted[nid]["email"]:
                continue
            if nid == "ai_approvals":
                chosen = routes.get(str((event.payload or {}).get("agent", "")))
                if chosen and str(user_id) not in chosen:
                    continue  # the area has its own approver (and backup)
            if event.actor_id == str(user_id):
                continue  # don't email people about what they just did
            hold = (
                pref is not None and nid in ROUTINE and (pref.digest or in_quiet_hours(pref, local))
            )
            if hold and pref is not None:
                pref.digest_queue = [
                    *pref.digest_queue,
                    {"subject": subject, "text": text, "path": path, "at": utcnow().isoformat()},
                ][-50:]
                continue
            await sender.send(
                EmailMessage(
                    to=email,
                    subject=subject,
                    text=text,
                    link=_link(path),
                    action_label="Open in Lanewise",
                )
            )
            sent += 1
    await session.commit()
    return sent


async def flush_digests(session: AsyncSession, control: AsyncSession, tenant_id: uuid.UUID) -> int:
    prefs = [p for p in (await _prefs(session, tenant_id)).values() if p.digest_queue]
    if not prefs:
        return 0
    profile = await session.scalar(
        select(CompanyProfile).where(CompanyProfile.tenant_id == tenant_id)
    )
    now = utcnow()
    local = now.astimezone(company_zone(profile))
    emails = {uid: email for uid, _, email, _ in await _members(control, tenant_id)}
    sent = 0
    for p in prefs:
        if in_quiet_hours(p, local):
            continue
        if p.digest and p.last_digest_at and now - p.last_digest_at < DIGEST_EVERY:
            continue
        to = emails.get(p.user_id)
        if to:
            lines = [f"• {i['subject']}" for i in p.digest_queue]
            n = len(lines)
            await get_email_sender().send(
                EmailMessage(
                    to=to,
                    subject=f"{n} update{'s' if n != 1 else ''} from Lanewise",
                    text="While you were away:\n\n" + "\n".join(lines),
                    link=_link("/agents"),
                    action_label="Open Lanewise",
                )
            )
            sent += 1
        p.digest_queue = []
        p.last_digest_at = now
    await session.commit()
    return sent


async def send_daily_brief(
    session: AsyncSession, control: AsyncSession, tenant_id: uuid.UUID, company: str
) -> bool:
    """Emails the operations brief once a day, at 7:00 company time or later."""
    from app.modules.ai.agents import find_briefing
    from app.modules.workspace.service import get_profile

    profile = await get_profile(session, tenant_id)
    now = utcnow()
    local = now.astimezone(company_zone(profile))
    if local.hour < BRIEF_HOUR or profile.brief_sent_on == local.date():
        await session.commit()
        return False
    profile.brief_sent_on = local.date()
    briefing = await find_briefing(session, tenant_id, now)
    text = briefing[0].body if briefing else "No open exceptions. Nothing needs attention."
    prefs = await _prefs(session, tenant_id)
    for user_id, _, email, role in await _members(control, tenant_id):
        if effective(prefs.get(user_id), role)["operations_brief"]["email"]:
            await get_email_sender().send(
                EmailMessage(
                    to=email,
                    subject=f"{company} operations brief · {local:%a %b} {local.day}",
                    text=text,
                    link=_link("/exceptions"),
                    action_label="Open exceptions",
                )
            )
    await session.commit()
    return True
