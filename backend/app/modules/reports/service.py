"""Sending scheduled reports: build the content once, email each recipient still on the team."""

import logging
import uuid
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.db import utcnow
from app.core.email import EmailMessage, get_email_sender
from app.modules.reports import content, export
from app.modules.reports.models import ScheduledReport

log = logging.getLogger("reports")


async def members(control: AsyncSession, tenant_id: uuid.UUID) -> dict[str, tuple[str, str]]:
    """user id -> (name, email) of the company's active members."""
    from app.modules.identity.models import Membership, User

    rows = await control.execute(
        select(User.id, User.name, User.email)
        .join(Membership, Membership.user_id == User.id)
        .where(Membership.tenant_id == tenant_id, User.is_active.is_(True))
    )
    return {str(i): (n or e, e) for i, n, e in rows.all()}


def link(days: int) -> str:
    return f"{get_settings().web_base_url.rstrip('/')}/analytics?days={days}"


async def send(
    session: AsyncSession, control: AsyncSession, r: ScheduledReport, company: str
) -> int:
    """Emails the report now. Returns how many people it went to."""
    days = content.DAYS[r.frequency]
    a = await content.analytics_for(session, r.tenant_id, days)
    name = content.report_name(r.report, r.frequency)
    period = content.period_label(a)
    summary = await content.written_summary(session, r.tenant_id, a) if r.include_summary else ""
    attachments: tuple[tuple[str, bytes, str], ...] = ()
    slug = name.lower().replace(" ", "-")
    if r.format == "pdf":
        pdf = content.report_pdf(name, company, r.report, a, summary)
        attachments = ((f"{slug}-{a.end}.pdf", pdf, "application/pdf"),)
    elif r.format in ("csv", "xlsx"):
        generated = datetime.now(content.zone(r.time_zone))
        args = (name, company, r.report, a, summary, generated)
        if r.format == "csv":
            attachments = ((f"{slug}-{a.end}.csv", export.report_csv(*args), "text/csv"),)
        else:
            data = export.report_xlsx(*args)
            attachments = ((f"{slug}-{a.end}.xlsx", data, export.XLSX_MIME),)

    rate = "—" if a.on_time_rate is None else f"{a.on_time_rate * 100:.1f}%"
    lines = [f"{name} for {company or 'your company'}, {period}."]
    if summary:
        lines.append(summary)
    lines.append(f"On-time {rate} · {a.delivered:,} deliveries · revenue ${a.revenue:,.0f}")
    lines.append(
        "The full report is attached."
        if attachments
        else "Open Analytics to see the same view with every chart."
    )
    lines.append(
        f"Scheduled by {r.created_by_name or 'a teammate'}. Change or stop it in Analytics."
    )

    team = await members(control, r.tenant_id)
    sent = 0
    for uid in r.recipients or []:
        who = team.get(str(uid))
        if not who:
            continue  # left the company: skipped
        await get_email_sender().send(
            EmailMessage(
                to=who[1],
                subject=f"{name} · {period}",
                text="\n\n".join(lines),
                link=link(days),
                action_label="Open Analytics",
                attachments=attachments,
            )
        )
        sent += 1
    return sent


async def send_due(
    session: AsyncSession, control: AsyncSession, tenant_id: uuid.UUID, company: str
) -> int:
    now = utcnow()
    due = list(
        await session.scalars(
            select(ScheduledReport).where(
                ScheduledReport.tenant_id == tenant_id,
                ScheduledReport.active.is_(True),
                ScheduledReport.next_run_at <= now,
            )
        )
    )
    total = 0
    for r in due:
        try:
            total += await send(session, control, r, company)
            r.last_sent_at, r.last_error = now, ""
        except Exception as exc:  # one report's failure must not stop the others
            log.exception("scheduled report %s failed", r.id)
            r.last_error = f"Couldn't send: {type(exc).__name__}"[:300]
        # The next one after now: missed runs (the worker was down) are not sent late in bulk.
        r.next_run_at = content.next_run(
            r.frequency, r.weekday, r.month_day, r.send_time, r.time_zone, now
        )
    await session.commit()
    return total
