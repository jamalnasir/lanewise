"""Scheduled reports: when they go out, previews, recipients, and the emails with PDF or CSV."""

import codecs
import uuid
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from httpx import AsyncClient
from sqlalchemy import select

from app.core.db import control_sessionmaker, open_tenant_session, tenant_db_name, utcnow
from app.core.email import get_dev_mailbox
from app.modules.reports import content, export
from app.modules.reports.models import ScheduledReport
from app.modules.reports.service import send_due


def test_next_run_times():
    # Thursday 1 Oct 2026, 15:00 UTC = 08:00 in Los Angeles (PDT).
    now = datetime(2026, 10, 1, 15, 0, tzinfo=UTC)
    la = "America/Los_Angeles"
    weekly = content.next_run("weekly", 0, 1, "07:00", la, now)
    assert weekly == datetime(2026, 10, 5, 14, 0, tzinfo=UTC)  # Mon 5 Oct, 07:00 PDT
    daily = content.next_run("daily", 0, 1, "07:00", la, now)
    assert daily == datetime(2026, 10, 2, 14, 0, tzinfo=UTC)  # today's 07:00 has passed
    later = content.next_run("daily", 0, 1, "09:30", la, now)
    assert later == datetime(2026, 10, 1, 16, 30, tzinfo=UTC)  # still today
    monthly = content.next_run("monthly", 0, 1, "07:00", la, now)
    assert monthly == datetime(2026, 11, 1, 15, 0, tzinfo=UTC)  # 07:00 PST: DST ended at 2am
    assert content.schedule_label("weekly", 0, 1, "07:00", la).startswith("Mondays · 7:00 AM")
    assert content.report_name("operations", "weekly") == "Weekly operations summary"


async def _me(client: AsyncClient) -> dict:
    return (await client.get("/v1/auth/me")).json()


async def test_schedule_preview_and_send(client: AsyncClient):
    opts = (await client.get("/v1/reports/options")).json()
    me = opts["me"]
    assert [m["user_id"] for m in opts["members"]] == [me]
    assert opts["time_zone"] == "America/Los_Angeles"  # the company's time zone

    preview = (
        await client.post(
            "/v1/reports/preview",
            json={
                "report": "operations",
                "frequency": "weekly",
                "weekday": 0,
                "send_time": "07:00",
            },
        )
    ).json()
    assert preview["name"] == "Weekly operations summary" and preview["days"] == 7
    assert preview["schedule"].startswith("Mondays · 7:00 AM")
    assert "No deliveries" in preview["summary"]  # nothing delivered yet: says so, invents nothing

    made = await client.post(
        "/v1/reports/scheduled",
        json={
            "report": "operations",
            "frequency": "weekly",
            "weekday": 0,
            "send_time": "07:00",
            "recipients": [me],
            "format": "pdf",
        },
    )
    assert made.status_code == 201, made.text
    r = made.json()
    assert r["recipients"][0]["user_id"] == me and r["can_edit"] and r["active"]
    assert r["next_run_at"] == preview["first_run_at"]

    # Make it due and let the worker's step send it.
    org = (await _me(client))["organization"]["id"]
    async with open_tenant_session(tenant_db_name(uuid.UUID(org))) as session:
        row = await session.scalar(select(ScheduledReport))
        row.next_run_at = utcnow() - timedelta(minutes=1)
        await session.commit()
        async with control_sessionmaker()() as control:
            assert await send_due(session, control, uuid.UUID(org), "Company A") == 1
        row = await session.scalar(select(ScheduledReport))
        assert row.last_sent_at is not None and row.next_run_at > utcnow()

    [mail] = [m for m in get_dev_mailbox().messages if m.subject.startswith("Weekly operations")]
    assert mail.to == "owner@a.example.com"
    assert mail.link.endswith("/analytics?days=7")
    [(filename, pdf, mime)] = mail.attachments
    assert filename.endswith(".pdf") and mime == "application/pdf" and pdf.startswith(b"%PDF-1.4")
    assert b"Weekly operations summary" in pdf

    # CSV instead, sent now.
    await client.patch(f"/v1/reports/scheduled/{r['id']}", json={"format": "csv"})
    sent = await client.post(f"/v1/reports/scheduled/{r['id']}/send")
    assert sent.json() == {"sent": 1}
    csv_mail = get_dev_mailbox().messages[0]
    [(name, data, mime)] = csv_mail.attachments
    assert name.endswith(".csv") and mime == "text/csv"
    # A byte-order mark so Excel reads the file as UTF-8.
    assert data.startswith(codecs.BOM_UTF8 + b"Weekly operations summary")
    await client.patch(f"/v1/reports/scheduled/{r['id']}", json={"format": "xlsx"})
    assert (await client.post(f"/v1/reports/scheduled/{r['id']}/send")).status_code == 200
    [(name, data, mime)] = get_dev_mailbox().messages[0].attachments
    assert name.endswith(".xlsx") and mime.endswith("spreadsheetml.sheet")
    assert data.startswith(b"PK")

    # Link only: no attachment.
    await client.patch(f"/v1/reports/scheduled/{r['id']}", json={"format": "link"})
    await client.post(f"/v1/reports/scheduled/{r['id']}/send")
    assert get_dev_mailbox().messages[0].attachments == ()

    listed = (await client.get("/v1/reports/scheduled")).json()
    assert len(listed) == 1 and listed[0]["format"] == "link"
    assert (await client.delete(f"/v1/reports/scheduled/{r['id']}")).status_code == 204
    assert (await client.get("/v1/reports/scheduled")).json() == []


async def test_recipients_must_be_teammates(client: AsyncClient, other_client: AsyncClient):
    stranger = (await other_client.get("/v1/reports/options")).json()["me"]
    bad = await client.post(
        "/v1/reports/scheduled", json={"recipients": [stranger], "frequency": "daily"}
    )
    assert bad.status_code == 400 and "aren't members" in bad.json()["error"]["message"]
    no_one = await client.post("/v1/reports/scheduled", json={"recipients": []})
    assert no_one.status_code == 422
    # Another company can't see or change this company's schedules.
    me = (await client.get("/v1/reports/options")).json()["me"]
    r = (await client.post("/v1/reports/scheduled", json={"recipients": [me]})).json()
    assert (await other_client.get("/v1/reports/scheduled")).json() == []
    assert (await other_client.delete(f"/v1/reports/scheduled/{r['id']}")).status_code == 404


def test_pdf_csv_and_excel_with_data():
    from types import SimpleNamespace as N

    a = N(
        days=7,
        start=datetime(2026, 9, 27).date(),
        end=datetime(2026, 10, 3).date(),
        delivered=120,
        on_time_rate=0.952,
        on_time_rate_prev=0.944,
        revenue=48210,
        revenue_prev=45000,
        revenue_per_shipment=401.75,
        revenue_per_mile=3.12,
        avg_transit_minutes=310.0,
        exceptions_per_100=2.5,
        fleet_utilization=0.81,
        series=[
            N(day=datetime(2026, 10, 3).date(), delivered=20, on_time=19, late=1, revenue=8000)
        ],
        by_customer=[N(name="Acme Retail", shipments=40, revenue=16000)],
        lanes=[
            N(lane="Oakland → Sacramento", shipments=30, on_time_rate=0.9, avg_delay_minutes=12.0)
        ],
        drivers=[N(name="Ana Local", deliveries=25, on_time_rate=1.0)],
    )
    pdf = content.report_pdf("Weekly operations summary", "Company A", "operations", a, "x " * 300)
    assert pdf.startswith(b"%PDF") and b"Acme Retail" in pdf and b"page 1 of" in pdf
    when = datetime(2026, 10, 4, 7, 0, tzinfo=ZoneInfo("America/Los_Angeles"))
    args = ("Weekly revenue by customer", "Company A", "revenue", a, "Revenue rose.", when)
    csv = export.report_csv(*args).decode("utf-8-sig")
    assert csv.startswith("Weekly revenue by customer\r\nCompany,Company A\r\n")
    assert 'Period,"Sep 27 to Oct 3, 2026 (7 days)"' in csv
    assert 'Generated,"Oct 4, 2026, 7:00 AM PDT"' in csv
    assert "Freight revenue (USD),48210.00,45000.00,+7%" in csv
    assert "Customer,Shipments,Revenue (USD),Share of revenue (%),Revenue per shipment (USD)" in csv
    assert "Acme Retail,40,16000.00,100.0,400.00" in csv and "Total,40,16000.00" in csv
    assert "LANES" not in csv  # the revenue report leaves the lanes out

    import io

    from openpyxl import load_workbook

    ops = ("Weekly operations summary", "Company A", "operations", a, "x " * 300, when)
    wb = load_workbook(io.BytesIO(export.report_xlsx(*ops)))
    assert wb.sheetnames == ["Overview", "Daily", "Lanes", "Drivers", "Customers"]
    overview = [c for row in wb["Overview"].iter_rows(values_only=True) for c in row if c]
    assert "Weekly operations summary" in overview and "On-time delivery rate" in overview
    lanes = wb["Lanes"]
    assert lanes["A7"].value == "Lane" and lanes["A8"].value == "Oakland → Sacramento"
    assert lanes["C8"].value == 0.9 and lanes["C8"].number_format == "0.0%"
    assert lanes.freeze_panes == "A8" and lanes.auto_filter.ref == "A7:D8"
    daily = wb["Daily"]
    assert [c.value for c in daily[9]] == ["Total", 20, 19, 1, 0.95, 8000.0]


async def test_analytics_download(client: AsyncClient):
    xlsx = await client.get("/v1/reports/export?days=30")
    assert xlsx.status_code == 200 and xlsx.content.startswith(b"PK")
    assert xlsx.headers["content-type"].endswith("spreadsheetml.sheet")
    assert ".xlsx" in xlsx.headers["content-disposition"]
    csv = await client.get("/v1/reports/export?days=7&format=csv")
    assert csv.status_code == 200 and csv.content.startswith(codecs.BOM_UTF8)
    assert "Operations summary · 7 days" in csv.content.decode("utf-8-sig")
    assert (await client.get("/v1/reports/export?format=pdf")).status_code == 422
