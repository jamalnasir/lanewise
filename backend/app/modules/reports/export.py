"""Spreadsheet versions of a scheduled report: a tidy, sectioned CSV and a styled Excel workbook.

Both are built from the same sections (key metrics, daily activity, lanes, drivers, customers),
which come straight from the Analytics numbers. Values stay as real numbers so they sort and
add up; units live in the column headers (CSV) or the cell number formats (Excel).
"""

import csv
import io
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal

from openpyxl import Workbook
from openpyxl.formatting.rule import CellIsRule, ColorScaleRule, DataBarRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet

from app.modules.insights.analyst import TARGET
from app.modules.reports.content import period_label

# Lanewise colours (web/src/app/globals.css).
BRAND = "5B3CF2"
BRAND_50 = "F2EFFF"
BRAND_100 = "E7E1FE"
BRAND_200 = "D3C9FD"
INK = "0E0E12"
INK_2 = "34343C"
MUTED = "6B6B76"
LINE = "E6E6E3"
BAND = "F8F8F6"
GOOD = "1F7A4D"
GOOD_BG = "E7F5EE"
BAD = "B42318"
BAD_BG = "FDECEA"
FONT = "Calibri"

# kind -> (Excel number format, CSV unit suffix for the header)
KINDS = {
    "text": ("@", ""),
    "date": ("ddd mmm d, yyyy", ""),
    "int": ("#,##0", ""),
    "num": ("#,##0.0", ""),
    "pct": ("0.0%", " (%)"),
    "money": ('"$"#,##0', " (USD)"),
    "money2": ('"$"#,##0.00', " (USD)"),
    "hours": ('0.0" h"', " (hours)"),
    "minutes": ('#,##0.0" min"', " (minutes)"),
}


@dataclass
class Column:
    header: str
    kind: str = "text"
    width: float = 14


@dataclass
class Table:
    sheet: str
    title: str
    note: str
    columns: list[Column]
    rows: list[list] = field(default_factory=list)
    total: list | None = None


@dataclass
class Metric:
    label: str
    kind: str
    current: float | None
    previous: float | None = None
    higher_is_better: bool = True

    def change(self) -> float | None:
        """Points for rates, a fraction for amounts; None without a previous figure."""
        if self.current is None or self.previous is None:
            return None
        if self.kind == "pct":
            return (self.current - self.previous) * 100
        if not self.previous:
            return None
        return (self.current - self.previous) / self.previous

    def change_text(self) -> str:
        c = self.change()
        if c is None:
            return ""
        if self.kind == "pct":
            return f"{c:+.1f} pts"
        return f"{c * 100:+.0f}%"

    def good(self) -> bool | None:
        c = self.change()
        if c is None or abs(c) < 1e-9:
            return None
        return (c > 0) == self.higher_is_better


def _f(v) -> float | None:
    return None if v is None else float(v)


def metrics(report: str, a) -> list[Metric]:
    on_time = Metric("On-time delivery rate", "pct", a.on_time_rate, a.on_time_rate_prev)
    delivered = Metric("Deliveries", "int", a.delivered)
    revenue = Metric("Freight revenue", "money", _f(a.revenue), _f(a.revenue_prev))
    per_ship = Metric("Revenue per shipment", "money2", _f(a.revenue_per_shipment))
    per_mile = Metric("Revenue per mile", "money2", _f(a.revenue_per_mile))
    mins = a.avg_transit_minutes
    transit = Metric(
        "Average transit time", "hours", None if mins is None else mins / 60, None, False
    )
    exc = Metric("Exceptions per 100 loads", "num", a.exceptions_per_100, None, False)
    util = Metric("Fleet utilization", "pct", a.fleet_utilization)
    if report == "revenue":
        return [revenue, delivered, per_ship, per_mile, on_time]
    if report == "on_time":
        return [on_time, delivered, transit, exc]
    return [on_time, delivered, revenue, per_ship, transit, exc, util]


def tables(report: str, a) -> list[Table]:
    out: list[Table] = []
    daily = Table(
        "Daily",
        "Daily activity",
        "Deliveries by the day they were due, with freight revenue.",
        [
            Column("Date", "date", 18),
            Column("Delivered", "int", 12),
            Column("On time", "int", 12),
            Column("Late", "int", 10),
            Column("On-time rate", "pct", 14),
            Column("Revenue", "money", 14),
        ],
    )
    for d in a.series:
        rate = d.on_time / d.delivered if d.delivered else None
        daily.rows.append([d.day, d.delivered, d.on_time, d.late, rate, _f(d.revenue)])
    on_time = sum(d.on_time for d in a.series)
    total = sum(d.delivered for d in a.series)
    daily.total = [
        "Total",
        total,
        on_time,
        sum(d.late for d in a.series),
        on_time / total if total else None,
        sum(float(d.revenue) for d in a.series),
    ]

    lanes = Table(
        "Lanes",
        "Lanes",
        "Every lane with a delivery in the period, as listed in Analytics.",
        [
            Column("Lane", "text", 36),
            Column("Shipments", "int", 12),
            Column("On-time rate", "pct", 14),
            Column("Average delay", "minutes", 15),
        ],
        [[la.lane, la.shipments, la.on_time_rate, la.avg_delay_minutes] for la in a.lanes],
    )
    drivers = Table(
        "Drivers",
        "Drivers",
        "Deliveries and on-time rate for each driver.",
        [Column("Driver", "text", 30), Column("Deliveries", "int", 12)]
        + [Column("On-time rate", "pct", 14)],
        [[d.name, d.deliveries, d.on_time_rate] for d in a.drivers],
    )
    revenue = sum(float(c.revenue) for c in a.by_customer)
    shipments = sum(c.shipments for c in a.by_customer)
    customers = Table(
        "Customers",
        "Revenue by customer",
        "Freight revenue from delivered shipments, largest first.",
        [
            Column("Customer", "text", 32),
            Column("Shipments", "int", 12),
            Column("Revenue", "money", 15),
            Column("Share of revenue", "pct", 17),
            Column("Revenue per shipment", "money2", 21),
        ],
        [
            [
                c.name,
                c.shipments,
                float(c.revenue),
                float(c.revenue) / revenue if revenue else None,
                float(c.revenue) / c.shipments if c.shipments else None,
            ]
            for c in a.by_customer
        ],
        [
            "Total",
            shipments,
            revenue,
            1.0 if revenue else None,
            revenue / shipments if shipments else None,
        ],
    )
    if report in ("operations", "on_time"):
        out += [daily, lanes, drivers]
    if report == "operations":
        out.append(customers)
    if report == "revenue":
        out += [customers, daily]
    return out


def _generated(when: datetime) -> str:
    clock = when.strftime("%I:%M %p").lstrip("0")
    return f"{when:%b} {when.day}, {when.year}, {clock} {when:%Z}".strip()


def _period(a) -> str:
    return f"{period_label(a)}, {a.end.year} ({a.days} days)"


# ---------------------------------------------------------------- CSV


def _csv_value(v, kind: str):
    if v is None:
        return ""
    if kind == "pct":
        return f"{v * 100:.1f}"
    if kind in ("money", "money2"):
        return f"{Decimal(str(v)):.2f}"
    if kind in ("hours", "num", "minutes"):
        return f"{v:.1f}"
    if kind == "date":
        return v.isoformat()
    return v


def report_csv(name: str, company: str, report: str, a, summary: str, generated: datetime) -> bytes:
    """A sectioned CSV: a title block, the summary, key metrics, then one titled table per
    section. Saved with a byte-order mark so Excel opens it as UTF-8."""
    out = io.StringIO()
    w = csv.writer(out, lineterminator="\r\n")
    w.writerow([name])
    w.writerow(["Company", company or "Lanewise"])
    w.writerow(["Period", _period(a)])
    w.writerow(["Generated", _generated(generated)])
    w.writerow(["Source", "Lanewise Analytics"])
    if summary:
        w.writerow([])
        w.writerow(["SUMMARY"])
        w.writerow([summary])

    w.writerow([])
    w.writerow(["KEY METRICS"])
    w.writerow(["Metric", "This period", "Previous period", "Change"])
    for m in metrics(report, a):
        unit = KINDS[m.kind][1]
        w.writerow(
            [
                m.label + unit,
                _csv_value(m.current, m.kind),
                _csv_value(m.previous, m.kind),
                m.change_text(),
            ]
        )
    w.writerow(["On-time target (%)", f"{TARGET * 100:.1f}"])

    for t in tables(report, a):
        w.writerow([])
        w.writerow([t.title.upper()])
        w.writerow([c.header + KINDS[c.kind][1] for c in t.columns])
        for r in t.rows:
            w.writerow([_csv_value(v, c.kind) for v, c in zip(r, t.columns, strict=True)])
        if not t.rows:
            w.writerow(["No data for this period"])
        elif t.total:
            w.writerow(
                [
                    v if i == 0 else _csv_value(v, c.kind)
                    for i, (v, c) in enumerate(zip(t.total, t.columns, strict=True))
                ]
            )
    return out.getvalue().encode("utf-8-sig")


# ---------------------------------------------------------------- Excel


def _fill(color: str) -> PatternFill:
    return PatternFill("solid", start_color=color, end_color=color)


def _font(size: float = 10, color: str = INK, bold: bool = False, italic: bool = False) -> Font:
    return Font(name=FONT, size=size, color=color, bold=bold, italic=italic)


HAIR = Side(style="thin", color=LINE)
STRONG = Side(style="medium", color=INK)


def _banner(ws: Worksheet, cols: int, company: str, title: str, subtitle: str) -> None:
    """The brand band across the top of every sheet."""
    end = get_column_letter(cols)
    for row, (text, font, height) in enumerate(
        [
            ((company or "Lanewise").upper(), _font(9, BRAND_100, bold=True), 22),
            (title, _font(18, "FFFFFF", bold=True), 30),
            (subtitle, _font(10, BRAND_100), 22),
        ],
        start=1,
    ):
        ws.merge_cells(f"A{row}:{end}{row}")
        cell = ws[f"A{row}"]
        cell.value = text
        cell.font = font
        cell.alignment = Alignment(vertical="center", indent=1)
        ws.row_dimensions[row].height = height
        for c in range(1, cols + 1):
            ws.cell(row, c).fill = _fill(BRAND)
    ws.row_dimensions[4].height = 8


def _page_setup(ws: Worksheet, name: str, header_row: int | None = None) -> None:
    ws.sheet_view.showGridLines = False
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_options.horizontalCentered = True
    ws.page_margins.left = ws.page_margins.right = 0.4
    ws.oddFooter.left.text = f"Lanewise · {name}"
    ws.oddFooter.left.size = 8
    ws.oddFooter.right.text = "Page &P of &N"
    ws.oddFooter.right.size = 8
    if header_row:
        ws.print_title_rows = f"{header_row}:{header_row}"


def _header(ws: Worksheet, row: int, headers: list[str], first_left: bool = True) -> None:
    for i, h in enumerate(headers, start=1):
        cell = ws.cell(row, i, h)
        cell.font = _font(10, "FFFFFF", bold=True)
        cell.fill = _fill(INK)
        align = "left" if i == 1 and first_left else "right"
        cell.alignment = Alignment(horizontal=align, vertical="center", indent=1, wrap_text=True)
    ws.row_dimensions[row].height = 24


def _cell(ws: Worksheet, row: int, col: int, value, kind: str, band: bool, bold=False):
    cell = ws.cell(row, col, value)
    cell.number_format = KINDS[kind][0] if value is not None else "@"
    if value is None:
        cell.value = "—"
    cell.font = _font(10, INK if col == 1 or bold else INK_2, bold=bold)
    cell.alignment = Alignment(
        horizontal="left" if col == 1 else "right", vertical="center", indent=1
    )
    cell.border = Border(bottom=HAIR)
    if band:
        cell.fill = _fill(BAND)
    return cell


def _overview(wb: Workbook, name, company, report, a, summary, generated, sheets) -> None:
    ws = wb.active
    ws.title = "Overview"
    cols = 4
    for col, width in zip("ABCD", (38, 18, 18, 16), strict=True):
        ws.column_dimensions[col].width = width
    _banner(ws, cols, company, name, _period(a))
    _page_setup(ws, name)

    row = 5
    ws.cell(
        row, 1, f"Generated {_generated(generated)} · Figures from Lanewise Analytics"
    ).font = _font(9, MUTED, italic=True)
    row += 2

    if summary:
        ws.cell(row, 1, "SUMMARY · OPERATIONS ANALYST").font = _font(9, BRAND, bold=True)
        row += 1
        ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=cols)
        cell = ws.cell(row, 1, summary)
        cell.font = _font(11, INK)
        cell.alignment = Alignment(wrap_text=True, vertical="top", indent=1)
        # Merged cells don't grow on their own: about 100 characters fit on a line at this width.
        lines = max(1, -(-len(summary) // 100))
        ws.row_dimensions[row].height = 15 * lines + 10
        for c in range(1, cols + 1):
            ws.cell(row, c).fill = _fill(BRAND_50)
            ws.cell(row, c).border = (
                Border(left=Side(style="thick", color=BRAND)) if c == 1 else Border()
            )
        row += 2

    ws.cell(row, 1, "KEY METRICS").font = _font(9, BRAND, bold=True)
    row += 1
    _header(ws, row, ["Metric", "This period", "Previous period", "Change"])
    row += 1
    for i, m in enumerate(metrics(report, a)):
        band = i % 2 == 1
        _cell(ws, row, 1, m.label, "text", band, bold=True)
        _cell(ws, row, 2, m.current, m.kind, band, bold=True)
        _cell(ws, row, 3, m.previous, m.kind, band)
        change = m.change()
        c = _cell(ws, row, 4, None if change is None else change, "text", band)
        if change is None:
            c.value = ""
        else:
            c.number_format = '+0.0" pts";-0.0" pts";0.0" pts"' if m.kind == "pct" else "+0%;-0%;0%"
            good = m.good()
            if good is not None:
                c.font = _font(10, GOOD if good else BAD, bold=True)
                c.fill = _fill(GOOD_BG if good else BAD_BG)
        ws.row_dimensions[row].height = 22
        row += 1

    rate = a.on_time_rate
    note = f"On-time target is {TARGET:.0%}."
    if rate is not None:
        gap = (rate - TARGET) * 100
        note += f" This period is {abs(gap):.1f} points {'above' if gap >= 0 else 'below'} it."
    ws.cell(row, 1, note).font = _font(9, MUTED, italic=True)
    row += 2

    ws.cell(row, 1, "IN THIS WORKBOOK").font = _font(9, BRAND, bold=True)
    row += 1
    for t in sheets:
        link = ws.cell(row, 1, f"{t.title}  →")
        link.hyperlink = f"#'{t.sheet}'!A1"
        link.font = Font(name=FONT, size=10, color=BRAND, underline="single")
        ws.merge_cells(start_row=row, start_column=2, end_row=row, end_column=cols)
        rows = f"{len(t.rows):,} row{'' if len(t.rows) == 1 else 's'}"
        ws.cell(row, 2, f"{t.note} {rows}.").font = _font(9, MUTED)
        ws.row_dimensions[row].height = 18
        row += 1
    ws.page_setup.fitToHeight = 1  # the overview prints on one page


def _sheet(wb: Workbook, t: Table, name: str, company: str, a) -> None:
    ws = wb.create_sheet(t.sheet)
    cols = len(t.columns)
    for i, c in enumerate(t.columns, start=1):
        ws.column_dimensions[get_column_letter(i)].width = c.width
    _banner(ws, cols, company, t.title, f"{name} · {_period(a)}")
    ws.cell(5, 1, t.note).font = _font(9, MUTED, italic=True)
    head = 7
    _header(ws, head, [c.header for c in t.columns])
    _page_setup(ws, name, head)
    ws.freeze_panes = ws.cell(head + 1, 1)

    if not t.rows:
        ws.merge_cells(start_row=head + 1, start_column=1, end_row=head + 1, end_column=cols)
        ws.cell(head + 1, 1, "No data for this period.").font = _font(10, MUTED, italic=True)
        return

    first = head + 1
    for r, values in enumerate(t.rows):
        for i, (v, c) in enumerate(zip(values, t.columns, strict=True), start=1):
            _cell(ws, first + r, i, v, c.kind, r % 2 == 1)
        ws.row_dimensions[first + r].height = 20
    last = first + len(t.rows) - 1
    span = f"A{head}:{get_column_letter(cols)}{last}"
    ws.auto_filter.ref = span

    if t.total:
        row = last + 1
        for i, (v, c) in enumerate(zip(t.total, t.columns, strict=True), start=1):
            cell = _cell(ws, row, i, v, "text" if i == 1 else c.kind, False, bold=True)
            cell.font = _font(10, INK, bold=True)
            cell.border = Border(top=STRONG, bottom=HAIR)
            cell.fill = _fill(BRAND_50)
        ws.row_dimensions[row].height = 22

    # Highlights that update if someone edits the numbers.
    for i, c in enumerate(t.columns, start=1):
        rng = f"{get_column_letter(i)}{first}:{get_column_letter(i)}{last}"
        if c.kind == "pct" and c.header == "On-time rate":
            ws.conditional_formatting.add(
                rng,
                CellIsRule(
                    operator="lessThan",
                    formula=[str(TARGET)],
                    font=Font(color=BAD, bold=True),
                    fill=_fill(BAD_BG),
                ),
            )
            ws.conditional_formatting.add(
                rng,
                CellIsRule(
                    operator="greaterThanOrEqual",
                    formula=[str(TARGET)],
                    font=Font(color=GOOD, bold=True),
                ),
            )
        elif c.kind == "money" and c.header == "Revenue":
            ws.conditional_formatting.add(
                rng, DataBarRule(start_type="num", start_value=0, end_type="max", color=BRAND_200)
            )
        elif c.kind == "minutes":
            ws.conditional_formatting.add(
                rng,
                ColorScaleRule(
                    start_type="num",
                    start_value=0,
                    start_color="FFFFFF",
                    end_type="max",
                    end_color="F6C9C4",
                ),
            )
        elif c.header == "Late":
            ws.conditional_formatting.add(
                rng,
                CellIsRule(operator="greaterThan", formula=["0"], font=Font(color=BAD, bold=True)),
            )


def report_xlsx(
    name: str, company: str, report: str, a, summary: str, generated: datetime
) -> bytes:
    """A styled workbook: an Overview sheet (summary, key metrics, contents) and one sheet per
    section with filters, frozen headers, totals and on-target highlighting."""
    wb = Workbook()
    sheets = tables(report, a)
    _overview(wb, name, company, report, a, summary, generated, sheets)
    for t in sheets:
        _sheet(wb, t, name, company, a)
    wb.properties.title = name
    wb.properties.subject = _period(a)
    wb.properties.creator = "Lanewise"
    wb.properties.company = company or "Lanewise"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
