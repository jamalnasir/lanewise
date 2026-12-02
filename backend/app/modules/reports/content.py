"""What a scheduled report contains: its name, period, the analyst's summary, PDF and CSV.

Everything comes from the same Analytics numbers the page shows (insights.api.analytics), and
the written summary only states those numbers and the Operations analyst's own findings.
"""

import csv
import io
import uuid
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from types import SimpleNamespace
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.carrier_gateway.invoice import MARGIN, PAGE_H, PAGE_W, _Page, _pdf

REPORTS = {
    "operations": "operations summary",
    "on_time": "on-time performance",
    "revenue": "revenue by customer",
}
FREQUENCIES = ("daily", "weekly", "monthly")
DAYS = {"daily": 7, "weekly": 7, "monthly": 30}  # the period each report covers
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def report_name(report: str, frequency: str) -> str:
    return f"{frequency.capitalize()} {REPORTS.get(report, report)}"


def zone(tz: str) -> ZoneInfo:
    try:
        return ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def next_run(
    frequency: str, weekday: int, month_day: int, send_time: str, tz: str, after: datetime
) -> datetime:
    """The first send time strictly after `after`, in UTC."""
    z = zone(tz)
    h, _, m = send_time.partition(":")
    at = time(int(h or 0) % 24, int(m or 0) % 60)
    local = after.astimezone(z)
    day = local.date()
    for _ in range(400):
        ok = (
            frequency == "daily"
            or (frequency == "weekly" and day.weekday() == weekday)
            or (frequency == "monthly" and day.day == month_day)
        )
        if ok:
            when = datetime.combine(day, at, z)
            if when > after:
                return when.astimezone(ZoneInfo("UTC"))
        day += timedelta(days=1)
    raise ValueError("No send time found")  # unreachable with valid settings


def schedule_label(frequency: str, weekday: int, month_day: int, send_time: str, tz: str) -> str:
    h, _, m = send_time.partition(":")
    t = datetime.combine(date(2026, 1, 1), time(int(h or 0), int(m or 0)))
    clock = t.strftime("%I:%M %p").lstrip("0")
    abbr = datetime.now(zone(tz)).strftime("%Z")
    if frequency == "weekly":
        return f"{WEEKDAYS[weekday]}s · {clock} {abbr}"
    if frequency == "monthly":
        suffix = (
            "th"
            if 10 <= month_day % 100 <= 20
            else {1: "st", 2: "nd", 3: "rd"}.get(month_day % 10, "th")
        )
        return f"The {month_day}{suffix} of each month · {clock} {abbr}"
    return f"Every day · {clock} {abbr}"


async def analytics_for(session: AsyncSession, tenant_id: uuid.UUID, days: int):
    from app.modules.insights.api import analytics

    return await analytics(days=days, tenant=SimpleNamespace(tenant_id=tenant_id), session=session)


def period_label(a) -> str:
    return f"{a.start:%b} {a.start.day} to {a.end:%b} {a.end.day}"


def _pct(v: float | None) -> str:
    return "—" if v is None else f"{v * 100:.1f}%"


def _money(v: Decimal | float | None) -> str:
    return "—" if v is None else f"${Decimal(v):,.0f}"


async def written_summary(session: AsyncSession, tenant_id: uuid.UUID, a) -> str:
    """The Operations analyst's summary: on-time against target and the prior period, what
    drove the late loads, and revenue. Only the analytics numbers and the analyst's findings."""
    from app.modules.insights.analyst import TARGET, _facts

    if not a.delivered:
        return f"No deliveries between {period_label(a)}, so there's nothing to report yet."
    parts = []
    rate, prev = a.on_time_rate, a.on_time_rate_prev
    if rate is not None:
        s = f"On-time delivery was {rate * 100:.1f}% across {a.delivered:,} deliveries"
        if prev is not None:
            diff = (rate - prev) * 100
            if abs(diff) < 0.05:
                s += ", level with the previous period"
            else:
                way = "up" if diff > 0 else "down"
                s += f", {way} {abs(diff):.1f} points on the previous period"
        s += f" and {'above' if rate >= TARGET else 'below'} the {TARGET * 100:.0f}% target."
        parts.append(s)
    facts = await _facts(session, tenant_id, a.days)
    detail = facts.summary()
    if detail and not detail.startswith("All "):
        parts.append(detail)
    if a.revenue:
        s = f"Freight revenue was {_money(a.revenue)}"
        if a.revenue_prev:
            change = (Decimal(a.revenue) - Decimal(a.revenue_prev)) / Decimal(a.revenue_prev) * 100
            if abs(change) <= 500:
                s += (
                    f", {'up' if change >= 0 else 'down'} {abs(change):.0f}% on the previous period"
                )
        parts.append(s + ".")
    return " ".join(parts)


# ---------------------------------------------------------------- CSV


def report_csv(report: str, a) -> bytes:
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(["Lanewise", f"{a.start} to {a.end}"])
    w.writerow(["Deliveries", a.delivered])
    w.writerow(["On-time %", "" if a.on_time_rate is None else f"{a.on_time_rate * 100:.1f}"])
    prev = a.on_time_rate_prev
    w.writerow(["On-time % (prior period)", "" if prev is None else f"{prev * 100:.1f}"])
    w.writerow(["Freight revenue", a.revenue])
    w.writerow(["Freight revenue (prior period)", a.revenue_prev])
    if report == "operations":
        w.writerow(["Exceptions per 100 loads", a.exceptions_per_100 or ""])
        util = a.fleet_utilization
        w.writerow(["Fleet utilization %", "" if util is None else f"{util * 100:.1f}"])
    w.writerow([])
    if report in ("operations", "on_time"):
        w.writerow(["Day", "Delivered", "On time", "Late", "Revenue"])
        for d in a.series:
            w.writerow([d.day, d.delivered, d.on_time, d.late, d.revenue])
        w.writerow([])
        w.writerow(["Lane", "Shipments", "On-time %", "Avg delay min"])
        for la in a.lanes:
            r = la.on_time_rate
            w.writerow(
                [la.lane, la.shipments, "" if r is None else f"{r * 100:.1f}", la.avg_delay_minutes]
            )
        w.writerow([])
        w.writerow(["Driver", "Deliveries", "On-time %"])
        for d in a.drivers:
            r = d.on_time_rate
            w.writerow([d.name, d.deliveries, "" if r is None else f"{r * 100:.1f}"])
        w.writerow([])
    if report in ("operations", "revenue"):
        w.writerow(["Customer", "Shipments", "Revenue"])
        for c in a.by_customer:
            w.writerow([c.name, c.shipments, c.revenue])
    return out.getvalue().encode("utf-8")


# ---------------------------------------------------------------- PDF


def _wrap(text: str, size: float, width: float) -> list[str]:
    per_line = max(20, int(width / (size * 0.5)))
    lines, line = [], ""
    for word in text.split():
        if line and len(line) + 1 + len(word) > per_line:
            lines.append(line)
            line = word
        else:
            line = f"{line} {word}".strip()
    if line:
        lines.append(line)
    return lines


@dataclass
class _Writer:
    pages: list[_Page]
    y: float = MARGIN

    @property
    def page(self) -> _Page:
        return self.pages[-1]

    def room(self, h: float) -> None:
        if self.y + h > PAGE_H - MARGIN:
            self.pages.append(_Page())
            self.y = MARGIN

    def table(self, title: str, head: list[str], rows: list[list[str]], widths: list[float]):
        self.room(48)
        self.page.text(MARGIN, self.y, title, 11, bold=True)
        self.y += 18
        xs = [MARGIN]
        for wd in widths[:-1]:
            xs.append(xs[-1] + wd)

        def row(cells: list[str], bold: bool = False) -> None:
            for i, (x, c) in enumerate(zip(xs, cells, strict=False)):
                if i == 0:
                    self.page.text(x, self.y, c[:48], 8.5, bold)
                else:
                    self.page.right(x + widths[i] - 4, self.y, c, 8.5, bold)
            self.y += 14

        row(head, bold=True)
        self.page.line(MARGIN, self.y - 10, PAGE_W - MARGIN, self.y - 10, 0.4)
        for r in rows:
            self.room(14)
            row(r)
        self.y += 12


def report_pdf(name: str, company: str, report: str, a, summary: str) -> bytes:
    w = _Writer([_Page()])
    p = w.page
    p.text(MARGIN, w.y + 6, company or "Lanewise", 9)
    p.text(MARGIN, w.y + 30, name, 20, bold=True)
    p.text(MARGIN, w.y + 48, f"{period_label(a)} · {a.days} days", 10)
    w.y += 72
    if summary:
        lines = _wrap(summary, 10, PAGE_W - 2 * MARGIN - 24)
        h = 26 + 14 * len(lines)
        p.box(MARGIN, w.y, PAGE_W - 2 * MARGIN, h, 0.95)
        p.text(MARGIN + 12, w.y + 16, "SUMMARY · OPERATIONS ANALYST", 7.5, bold=True)
        for i, line in enumerate(lines):
            p.text(MARGIN + 12, w.y + 32 + 14 * i, line, 10)
        w.y += h + 22

    kpis = [
        ("On-time", _pct(a.on_time_rate), f"prev {_pct(a.on_time_rate_prev)}"),
        ("Deliveries", f"{a.delivered:,}", ""),
        ("Freight revenue", _money(a.revenue), f"prev {_money(a.revenue_prev)}"),
    ]
    if report == "operations":
        exc = a.exceptions_per_100
        kpis.append(("Exceptions / 100", "—" if exc is None else f"{exc:.1f}", ""))
    elif report == "revenue":
        kpis.append(("Per shipment", _money(a.revenue_per_shipment), ""))
    else:
        mins = a.avg_transit_minutes
        kpis.append(("Avg transit", "—" if mins is None else f"{mins / 60:.1f} h", ""))
    cell = (PAGE_W - 2 * MARGIN) / len(kpis)
    for i, (label, value, note) in enumerate(kpis):
        x = MARGIN + i * cell
        p.text(x, w.y, label.upper(), 7.5, bold=True)
        p.text(x, w.y + 20, value, 16)
        if note:
            p.text(x, w.y + 34, note, 8)
    w.y += 58

    full = PAGE_W - 2 * MARGIN
    if report in ("operations", "on_time"):
        w.table(
            "Lanes",
            ["Lane", "Shipments", "On-time", "Avg delay"],
            [
                [
                    la.lane,
                    str(la.shipments),
                    _pct(la.on_time_rate),
                    f"{la.avg_delay_minutes:.0f} min",
                ]
                for la in a.lanes[:15]
            ],
            [full - 240, 80, 80, 80],
        )
        w.table(
            "Drivers",
            ["Driver", "Deliveries", "On-time"],
            [[d.name, str(d.deliveries), _pct(d.on_time_rate)] for d in a.drivers[:15]],
            [full - 160, 80, 80],
        )
    if report in ("operations", "revenue"):
        w.table(
            "Revenue by customer",
            ["Customer", "Shipments", "Revenue"],
            [[c.name, str(c.shipments), _money(c.revenue)] for c in a.by_customer[:20]],
            [full - 180, 80, 100],
        )
    if report == "on_time":
        w.table(
            "By day",
            ["Day", "Delivered", "On time", "Late"],
            [
                [f"{d.day:%a %b} {d.day.day}", str(d.delivered), str(d.on_time), str(d.late)]
                for d in a.series[-31:]
            ],
            [full - 240, 80, 80, 80],
        )
    for i, page in enumerate(w.pages, start=1):
        page.text(MARGIN, PAGE_H - 24, f"Lanewise · {name} · page {i} of {len(w.pages)}", 7.5)
    return _pdf(w.pages)
