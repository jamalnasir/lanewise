"""Scheduled reports API (Analytics › Schedule report).

Anyone who works with shipments can schedule a report for teammates; recipients must be
members of the company. The creator and owners/admins can change or remove a schedule.
"""

import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_control_session, utcnow
from app.core.errors import DomainError, NotFound
from app.core.files import CSV, XLSX, file_route
from app.core.outbox import record_event
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.identity.models import ADMIN_ROLES, OPERATOR_ROLES, Organization
from app.modules.reports import content, export, service
from app.modules.reports.models import ScheduledReport

router = APIRouter(prefix="/v1/reports", tags=["reports"])
operators = require_role(OPERATOR_ROLES)
MAX_SCHEDULES = 30

Report = Literal["operations", "on_time", "revenue"]
Frequency = Literal["daily", "weekly", "monthly"]
Format = Literal["pdf", "xlsx", "csv", "link"]
TIME = r"^([01]\d|2[0-3]):[0-5]\d$"


class ReportScheduleFields(BaseModel):
    report: Report = "operations"
    frequency: Frequency = "weekly"
    weekday: int = Field(default=0, ge=0, le=6)
    month_day: int = Field(default=1, ge=1, le=28)
    send_time: str = Field(default="07:00", pattern=TIME)
    time_zone: str = Field(default="", max_length=64)  # "" = the company's time zone


class ReportScheduleIn(ReportScheduleFields):
    recipients: list[uuid.UUID] = Field(min_length=1, max_length=50)
    format: Format = "pdf"
    include_summary: bool = True


class ReportSchedulePatch(BaseModel):
    report: Report | None = None
    frequency: Frequency | None = None
    weekday: int | None = Field(default=None, ge=0, le=6)
    month_day: int | None = Field(default=None, ge=1, le=28)
    send_time: str | None = Field(default=None, pattern=TIME)
    recipients: list[uuid.UUID] | None = Field(default=None, min_length=1, max_length=50)
    format: Format | None = None
    include_summary: bool | None = None
    active: bool | None = None


class ReportRecipientOut(BaseModel):
    user_id: uuid.UUID
    name: str
    email: str


class ReportScheduleOut(BaseModel):
    id: uuid.UUID
    name: str
    report: str
    frequency: str
    weekday: int
    month_day: int
    send_time: str
    time_zone: str
    schedule: str  # "Mondays · 7:00 AM PDT"
    recipients: list[ReportRecipientOut]
    format: str
    include_summary: bool
    active: bool
    next_run_at: datetime
    last_sent_at: datetime | None
    last_error: str
    created_by_name: str
    can_edit: bool


class ReportOptionsOut(BaseModel):
    reports: dict[str, str]
    time_zone: str
    members: list[ReportRecipientOut]
    me: uuid.UUID


class ReportPreviewOut(BaseModel):
    name: str
    period: str
    days: int
    schedule: str
    first_run_at: datetime
    summary: str


async def _company_tz(session: AsyncSession, t: uuid.UUID) -> str:
    from app.modules.workspace.service import get_profile

    return (await get_profile(session, t)).time_zone or "UTC"


def _can_edit(tenant: TenantContext, r: ScheduledReport) -> bool:
    return r.created_by == tenant.user_id or tenant.role in {str(x) for x in ADMIN_ROLES}


def _out(
    r: ScheduledReport, team: dict[str, tuple[str, str]], tenant: TenantContext
) -> ReportScheduleOut:
    return ReportScheduleOut(
        id=r.id,
        name=content.report_name(r.report, r.frequency),
        report=r.report,
        frequency=r.frequency,
        weekday=r.weekday,
        month_day=r.month_day,
        send_time=r.send_time,
        time_zone=r.time_zone,
        schedule=content.schedule_label(
            r.frequency, r.weekday, r.month_day, r.send_time, r.time_zone
        ),
        recipients=[
            ReportRecipientOut(user_id=uuid.UUID(u), name=team[u][0], email=team[u][1])
            for u in r.recipients or []
            if u in team
        ],
        format=r.format,
        include_summary=r.include_summary,
        active=r.active,
        next_run_at=r.next_run_at,
        last_sent_at=r.last_sent_at,
        last_error=r.last_error,
        created_by_name=r.created_by_name,
        can_edit=_can_edit(tenant, r),
    )


async def _get(session: AsyncSession, tenant: TenantContext, rid: uuid.UUID) -> ScheduledReport:
    r = await session.scalar(
        select(ScheduledReport).where(
            ScheduledReport.tenant_id == tenant.tenant_id, ScheduledReport.id == rid
        )
    )
    if r is None:
        raise NotFound("Scheduled report not found")
    return r


def _check_recipients(ids: list[uuid.UUID], team: dict[str, tuple[str, str]]) -> list[str]:
    out = sorted({str(i) for i in ids})
    if missing := [i for i in out if i not in team]:
        raise DomainError(f"{len(missing)} recipient(s) aren't members of this company")
    return out


@router.get("/options", response_model=ReportOptionsOut)
async def options(
    tenant: TenantContext = Depends(operators),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    team = await service.members(control, tenant.tenant_id)
    return ReportOptionsOut(
        reports={k: v.capitalize() for k, v in content.REPORTS.items()},
        time_zone=await _company_tz(session, tenant.tenant_id),
        members=sorted(
            (
                ReportRecipientOut(user_id=uuid.UUID(u), name=n, email=e)
                for u, (n, e) in team.items()
            ),
            key=lambda m: m.name.lower(),
        ),
        me=tenant.user_id,
    )


@router.get("/export", **file_route(XLSX, CSV))
async def export_report(
    days: int = Query(default=30, ge=7, le=90),
    format: Literal["xlsx", "csv"] = "xlsx",
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """The Analytics page as a download: the operations summary for the chosen period, with
    the analyst's summary, as a styled Excel workbook or a sectioned CSV."""
    t = tenant.tenant_id
    a = await content.analytics_for(session, t, days)
    org = await control.get(Organization, t)
    company = org.name if org else ""
    summary = await content.written_summary(session, t, a)
    when = datetime.now(content.zone(await _company_tz(session, t)))
    name = f"Operations summary · {days} days"
    args = (name, company, "operations", a, summary, when)
    stem = f"lanewise-analytics-{a.start}-to-{a.end}"
    if format == "csv":
        body, mime = export.report_csv(*args), "text/csv; charset=utf-8"
    else:
        body, mime = export.report_xlsx(*args), export.XLSX_MIME
    return Response(
        body,
        media_type=mime,
        headers={
            "Content-Disposition": f'attachment; filename="{stem}.{format}"',
            "Cache-Control": "private, no-store",
        },
    )


@router.post("/preview", response_model=ReportPreviewOut)
async def preview(
    body: ReportScheduleFields,
    tenant: TenantContext = Depends(operators),
    session: AsyncSession = Depends(get_tenant_session),
):
    """What the next report would say, and when the first one goes out."""
    tz = body.time_zone or await _company_tz(session, tenant.tenant_id)
    days = content.DAYS[body.frequency]
    a = await content.analytics_for(session, tenant.tenant_id, days)
    return ReportPreviewOut(
        name=content.report_name(body.report, body.frequency),
        period=content.period_label(a),
        days=days,
        schedule=content.schedule_label(
            body.frequency, body.weekday, body.month_day, body.send_time, tz
        ),
        first_run_at=content.next_run(
            body.frequency, body.weekday, body.month_day, body.send_time, tz, utcnow()
        ),
        summary=await content.written_summary(session, tenant.tenant_id, a),
    )


@router.get("/scheduled", response_model=list[ReportScheduleOut])
async def list_schedules(
    tenant: TenantContext = Depends(operators),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    rows = await session.scalars(
        select(ScheduledReport)
        .where(ScheduledReport.tenant_id == tenant.tenant_id)
        .order_by(ScheduledReport.created_at)
    )
    team = await service.members(control, tenant.tenant_id)
    return [_out(r, team, tenant) for r in rows]


@router.post("/scheduled", response_model=ReportScheduleOut, status_code=status.HTTP_201_CREATED)
async def create_schedule(
    body: ReportScheduleIn,
    tenant: TenantContext = Depends(operators),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    t = tenant.tenant_id
    count = await session.scalar(select(func.count()).where(ScheduledReport.tenant_id == t)) or 0
    if count >= MAX_SCHEDULES:
        raise DomainError(f"Up to {MAX_SCHEDULES} scheduled reports per workspace")
    team = await service.members(control, t)
    tz = body.time_zone or await _company_tz(session, t)
    if content.zone(tz).key != tz:
        raise DomainError("Unknown time zone")
    r = ScheduledReport(
        tenant_id=t,
        report=body.report,
        frequency=body.frequency,
        weekday=body.weekday,
        month_day=body.month_day,
        send_time=body.send_time,
        time_zone=tz,
        recipients=_check_recipients(body.recipients, team),
        format=body.format,
        include_summary=body.include_summary,
        next_run_at=content.next_run(
            body.frequency, body.weekday, body.month_day, body.send_time, tz, utcnow()
        ),
        created_by=tenant.user_id,
        created_by_name=team.get(str(tenant.user_id), ("", ""))[0],
    )
    session.add(r)
    record_event(
        session,
        t,
        "report.scheduled",
        str(r.id),
        {"name": content.report_name(r.report, r.frequency), "recipients": len(r.recipients)},
    )
    await session.commit()
    return _out(r, team, tenant)


@router.patch("/scheduled/{report_id}", response_model=ReportScheduleOut)
async def update_schedule(
    report_id: uuid.UUID,
    body: ReportSchedulePatch,
    tenant: TenantContext = Depends(operators),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    r = await _get(session, tenant, report_id)
    if not _can_edit(tenant, r):
        raise DomainError("Only the person who scheduled it, or an owner or admin, can change it")
    team = await service.members(control, tenant.tenant_id)
    changes = body.model_dump(exclude_unset=True)
    if "recipients" in changes:
        changes["recipients"] = _check_recipients(body.recipients or [], team)
    for k, v in changes.items():
        setattr(r, k, v)
    r.next_run_at = content.next_run(
        r.frequency, r.weekday, r.month_day, r.send_time, r.time_zone, utcnow()
    )
    record_event(
        session,
        tenant.tenant_id,
        "report.schedule_changed",
        str(r.id),
        {"name": content.report_name(r.report, r.frequency), "fields": list(changes)},
    )
    await session.commit()
    return _out(r, team, tenant)


@router.delete("/scheduled/{report_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_schedule(
    report_id: uuid.UUID,
    tenant: TenantContext = Depends(operators),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    r = await _get(session, tenant, report_id)
    if not _can_edit(tenant, r):
        raise DomainError("Only the person who scheduled it, or an owner or admin, can remove it")
    await session.delete(r)
    record_event(
        session,
        tenant.tenant_id,
        "report.unscheduled",
        str(report_id),
        {"name": content.report_name(r.report, r.frequency)},
    )
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


class ReportSentOut(BaseModel):
    sent: int


@router.post("/scheduled/{report_id}/send", response_model=ReportSentOut)
async def send_now(
    report_id: uuid.UUID,
    tenant: TenantContext = Depends(operators),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    """Sends this report to its recipients now; the schedule is unchanged."""
    r = await _get(session, tenant, report_id)
    if not _can_edit(tenant, r):
        raise DomainError("Only the person who scheduled it, or an owner or admin, can send it")
    org = await control.get(Organization, tenant.tenant_id)
    sent = await service.send(session, control, r, org.name if org else "")
    r.last_sent_at, r.last_error = utcnow(), ""
    await session.commit()
    return ReportSentOut(sent=sent)
