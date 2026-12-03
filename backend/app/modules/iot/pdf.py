"""Temperature log PDF: a shipment's cold-chain record for the receiver, an auditor or a claim.

Page one has the shipment, the required range and whether it was kept, a chart (the range as a
band, one line per sensor, excursions shaded), the sensors and the excursions. Every reading
follows in a table. Times are in the company's time zone and temperatures in its unit (both are
stated on the page). Drawn with the same small PDF writer as the commercial invoice.
"""

from dataclasses import dataclass
from datetime import datetime, tzinfo
from decimal import Decimal

from app.modules.carrier_gateway.invoice import MARGIN, PAGE_H, PAGE_W, _Page, _pdf
from app.modules.iot.models import Device, Excursion, Reading

MAX_ROWS = 10_000  # readings listed; the chart and the figures still use them all
ROW_H = 12.5
LINE_COLORS = [  # one per sensor (RGB 0-1)
    (0.18, 0.36, 0.85),
    (0.85, 0.45, 0.10),
    (0.20, 0.60, 0.35),
    (0.55, 0.30, 0.75),
    (0.10, 0.60, 0.70),
]


@dataclass
class LogInput:
    company: str
    number: str
    customer: str
    reference: str
    origin: str
    destination: str
    carrier: str
    tracking_number: str
    status: str
    min_c: Decimal | None
    max_c: Decimal | None
    readings: list[Reading]
    excursions: list[Excursion]
    devices: dict  # device id -> Device (every device that sent a reading, or rides along)
    zone: tzinfo
    zone_name: str
    unit: str  # "C" | "F"
    generated_at: datetime
    in_range_pct: float | None = None
    minutes_out: int = 0
    lowest_c: Decimal | None = None
    highest_c: Decimal | None = None
    average_c: Decimal | None = None


def _temp(c: Decimal | float | None, unit: str, digits: int = 1) -> str:
    if c is None:
        return "-"
    v = float(c) * 9 / 5 + 32 if unit == "F" else float(c)
    return f"{v:.{digits}f} °{unit}"


def _num(c: Decimal | float, unit: str) -> float:
    return float(c) * 9 / 5 + 32 if unit == "F" else float(c)


def _when(at: datetime | None, zone: tzinfo, seconds: bool = False) -> str:
    if at is None:
        return "-"
    local = at.astimezone(zone)
    return local.strftime("%b %d, %Y %H:%M:%S" if seconds else "%b %d, %Y %H:%M").replace(" 0", " ")


def _duration(minutes: int) -> str:
    if minutes < 60:
        return f"{minutes} min"
    h, m = divmod(minutes, 60)
    return f"{h} h {m} min" if m else f"{h} h"


def _range_text(d: LogInput) -> str:
    if d.min_c is None and d.max_c is None:
        return "No range set"
    if d.min_c is None:
        return f"At most {_temp(d.max_c, d.unit)}"
    if d.max_c is None:
        return f"At least {_temp(d.min_c, d.unit)}"
    return f"{_temp(d.min_c, d.unit)} to {_temp(d.max_c, d.unit)}"


def _outside(d: LogInput, c: Decimal | None) -> bool:
    if c is None:
        return False
    return (d.max_c is not None and c > d.max_c) or (d.min_c is not None and c < d.min_c)


def _color(p: _Page, rgb: tuple[float, float, float], stroke: bool = True) -> None:
    p.ops.append(f"{rgb[0]:.2f} {rgb[1]:.2f} {rgb[2]:.2f} {'RG' if stroke else 'rg'}")


def _rect(p: _Page, x: float, y: float, w: float, h: float, rgb: tuple[float, float, float]):
    _color(p, rgb, stroke=False)
    p.ops.append(f"{x:.1f} {PAGE_H - y - h:.1f} {w:.1f} {h:.1f} re f 0 g")


def _chart(p: _Page, d: LogInput, top: float, height: float) -> None:
    left, right = MARGIN + 34, PAGE_W - MARGIN
    bottom = top + height
    temps = [r for r in d.readings if r.temperature_c is not None]
    p.text(MARGIN, top - 10, "TEMPERATURE OVER TIME", size=8, bold=True)
    if not temps:
        p.box(MARGIN, top, PAGE_W - 2 * MARGIN, height, 0.96)
        p.text(MARGIN + 12, top + height / 2, "No temperature readings yet.", size=9.5)
        return
    values = [_num(r.temperature_c, d.unit) for r in temps]  # type: ignore[arg-type]
    bounds = [_num(x, d.unit) for x in (d.min_c, d.max_c) if x is not None]
    lo, hi = min(values + bounds), max(values + bounds)
    pad = max((hi - lo) * 0.12, 1.0)
    lo, hi = lo - pad, hi + pad
    t0, t1 = temps[0].recorded_at, temps[-1].recorded_at
    span = max((t1 - t0).total_seconds(), 60.0)

    def x_of(at: datetime) -> float:
        return left + (at - t0).total_seconds() / span * (right - left)

    def y_of(v: float) -> float:
        return bottom - (v - lo) / (hi - lo) * height

    # The range as a band, excursions shaded, then the grid.
    if bounds:
        band_hi = y_of(_num(d.max_c, d.unit)) if d.max_c is not None else top
        band_lo = y_of(_num(d.min_c, d.unit)) if d.min_c is not None else bottom
        _rect(p, left, band_hi, right - left, band_lo - band_hi, (0.90, 0.97, 0.91))
    for e in d.excursions:
        x1 = max(left, x_of(max(e.started_at, t0)))
        x2 = min(right, x_of(min(e.ended_at or t1, t1)))
        if x2 > x1:
            _rect(p, x1, top, max(x2 - x1, 1.5), height, (0.99, 0.88, 0.88))
    p.ops.append("0.85 G")
    for i in range(5):
        v = lo + (hi - lo) * i / 4
        y = y_of(v)
        p.ops.append(f"0.4 w {left:.1f} {PAGE_H - y:.1f} m {right:.1f} {PAGE_H - y:.1f} l S")
        p.right(left - 4, y + 3, f"{v:.0f}", size=7)
    p.ops.append("0 G")
    p.line(left, bottom, right, bottom, 0.6)
    for frac in (0, 0.5, 1):
        at = t0 + (t1 - t0) * frac
        label = _when(at, d.zone)
        x = left + (right - left) * frac
        (p.text if frac == 0 else p.right if frac == 1 else p.text)(
            x - (40 if frac == 0.5 else 0), bottom + 12, label, size=7
        )
    p.text(MARGIN, top + 4, f"°{d.unit}", size=7)

    # One line per sensor.
    by_device: dict = {}
    for r in temps:
        by_device.setdefault(r.device_id, []).append(r)
    for i, (device_id, rows) in enumerate(by_device.items()):
        step = max(1, len(rows) // 700)
        pts = rows[::step] + ([rows[-1]] if (len(rows) - 1) % step else [])
        _color(p, LINE_COLORS[i % len(LINE_COLORS)])
        path = [
            f"{x_of(r.recorded_at):.1f} {PAGE_H - y_of(_num(r.temperature_c, d.unit)):.1f}"  # type: ignore[arg-type]
            for r in pts
        ]
        if len(path) == 1:
            x, y = path[0].split()
            path.append(f"{float(x) + 1.5:.1f} {y}")
        p.ops.append("1.1 w " + path[0] + " m " + " ".join(f"{q} l" for q in path[1:]) + " S")
        name = d.devices[device_id].name if device_id in d.devices else "Sensor"
        lx = right - (len(by_device) - i) * 130  # the legend, right of the title
        p.ops.append(
            f"1.6 w {lx:.1f} {PAGE_H - top + 12:.1f} m {lx + 14:.1f} {PAGE_H - top + 12:.1f} l S"
        )
        p.text(lx + 18, top - 9, name[:24], size=7)
    p.ops.append("0 G")


def temperature_log_pdf(d: LogInput) -> bytes:
    pages = [_Page()]
    p = pages[0]
    p.text(MARGIN, 62, "TEMPERATURE LOG", size=18, bold=True)
    p.text(MARGIN, 80, f"Shipment {d.number}", size=10, bold=True)
    p.right(PAGE_W - MARGIN, 52, d.company[:48], size=10, bold=True)
    p.right(PAGE_W - MARGIN, 66, f"Generated {_when(d.generated_at, d.zone)}", size=8.5)
    p.right(PAGE_W - MARGIN, 79, f"Times: {d.zone_name}", size=8.5)
    p.line(MARGIN, 92, PAGE_W - MARGIN, 92, 1.2)

    # The shipment, and the result.
    facts = [
        ("Customer", d.customer + (f"  (ref. {d.reference})" if d.reference else "")),
        ("From", d.origin),
        ("To", d.destination),
        ("Carrier", f"{d.carrier.upper()} {d.tracking_number}".strip() or "-"),
        ("Status", d.status.replace("_", " ").capitalize()),
    ]
    for i, (label, value) in enumerate(facts):
        p.text(MARGIN, 112 + i * 14, label, size=8, bold=True)
        p.text(MARGIN + 58, 112 + i * 14, value[:52], size=9)
    temps = [r for r in d.readings if r.temperature_c is not None]
    ranged = d.min_c is not None or d.max_c is not None
    if not temps:
        verdict, good = "No temperature readings", None
    elif not ranged:
        verdict, good = "No range set to check against", None
    elif d.excursions:
        n = len(d.excursions)
        verdict = f"Out of range {_duration(d.minutes_out)} ({n} excursion{'s' if n != 1 else ''})"
        good = False
    else:
        verdict, good = "Kept in range", True
    x = PAGE_W / 2 + 20
    w = PAGE_W - MARGIN - x
    color = {True: (0.89, 0.97, 0.90), False: (0.99, 0.89, 0.89), None: (0.95, 0.95, 0.96)}[good]
    _rect(p, x, 100, w, 30, color)
    p.text(x + 10, 119, verdict, size=11, bold=True)
    summary = [
        ("Required range", _range_text(d)),
        (
            "Readings",
            f"{len(d.readings):,}"
            + (
                f"  ({_when(d.readings[0].recorded_at, d.zone)} to "
                f"{_when(d.readings[-1].recorded_at, d.zone)})"
                if d.readings
                else ""
            ),
        ),
        ("Lowest / highest", f"{_temp(d.lowest_c, d.unit)} / {_temp(d.highest_c, d.unit)}"),
        ("Average", _temp(d.average_c, d.unit, 2)),
        (
            "In range",
            f"{d.in_range_pct * 100:.1f}% of readings" if d.in_range_pct is not None else "-",
        ),
    ]
    for i, (label, value) in enumerate(summary):
        p.text(x, 146 + i * 13, label, size=8, bold=True)
        p.text(x + 78, 146 + i * 13, value[:58], size=8.5)

    _chart(p, d, top=236, height=150)

    # Sensors.
    y = 436
    p.text(MARGIN, y, "SENSORS", size=8, bold=True)
    y += 14
    counts: dict = {}
    for r in d.readings:
        counts[r.device_id] = counts.get(r.device_id, 0) + 1
    for device_id, dev in d.devices.items():
        dv: Device = dev
        rows = [r for r in d.readings if r.device_id == device_id]
        about = " · ".join(x for x in (dv.model, dv.serial and f"S/N {dv.serial}") if x)
        p.text(MARGIN, y, dv.name[:40], size=9, bold=True)
        p.text(MARGIN + 180, y, about[:40], size=8.5)
        p.right(
            PAGE_W - MARGIN,
            y,
            f"{counts.get(device_id, 0):,} readings"
            + (
                f", {_when(rows[0].recorded_at, d.zone)} to {_when(rows[-1].recorded_at, d.zone)}"
                if rows
                else ""
            ),
            size=8.5,
        )
        y += 14
    if not d.devices:
        p.text(MARGIN, y, "No sensor on this shipment.", size=9)
        y += 14

    # Excursions.
    y += 10
    p.text(MARGIN, y, "EXCURSIONS", size=8, bold=True)
    y += 14
    if not d.excursions:
        p.text(MARGIN, y, "None." if ranged else "No range set.", size=9)
        y += 14
    for e in d.excursions:
        if y > PAGE_H - 70:
            p = _Page()
            pages.append(p)
            y = 60
        mins = int((((e.ended_at or d.generated_at) - e.started_at).total_seconds()) // 60)
        word = "Too warm" if e.direction == "high" else "Too cold"
        name = d.devices[e.device_id].name if e.device_id in d.devices else "Sensor"
        end = _when(e.ended_at, d.zone) if e.ended_at else "still out of range"
        p.text(MARGIN, y, f"{word}: {_when(e.started_at, d.zone)} to {end}", size=9, bold=True)
        p.right(
            PAGE_W - MARGIN,
            y,
            f"{_duration(mins)} · worst {_temp(e.worst_c, d.unit)} "
            f"(limit {_temp(e.limit_c, d.unit)}) · {name[:24]}",
            size=8.5,
        )
        y += 14

    # Every reading.
    cols = [
        (MARGIN + 4, "Time", "l"),
        (MARGIN + 150, "Sensor", "l"),
        (MARGIN + 330, "Temperature", "r"),
        (MARGIN + 400, "Humidity", "r"),
        (MARGIN + 460, "Battery", "r"),
        (PAGE_W - MARGIN - 4, "Range", "r"),
    ]

    def header(page: _Page, top: float) -> None:
        page.box(MARGIN, top - 10, PAGE_W - 2 * MARGIN, 15, 0.92)
        for cx, title, align in cols:
            (page.text if align == "l" else page.right)(cx, top, title, size=7.5, bold=True)

    y += 16
    if y > PAGE_H - 120:
        p = _Page()
        pages.append(p)
        y = 60
    p.text(MARGIN, y, "READINGS", size=8, bold=True)
    y += 18
    header(p, y)
    y += ROW_H + 4
    listed = d.readings[:MAX_ROWS]
    for r in listed:
        if y > PAGE_H - 54:
            p = _Page()
            pages.append(p)
            y = 60
            header(p, y)
            y += ROW_H + 4
        out = _outside(d, r.temperature_c)
        name = d.devices[r.device_id].name if r.device_id in d.devices else "Sensor"
        values = [
            _when(r.recorded_at, d.zone, seconds=True),
            name[:30],
            _temp(r.temperature_c, d.unit, 2),
            f"{float(r.humidity_pct):.0f}%" if r.humidity_pct is not None else "-",
            f"{r.battery_pct}%" if r.battery_pct is not None else "-",
            ("OUT" if out else "in") if (ranged and r.temperature_c is not None) else "-",
        ]
        if out:
            _rect(p, MARGIN, y - 9, PAGE_W - 2 * MARGIN, ROW_H, (0.99, 0.91, 0.91))
        for (cx, _, align), value in zip(cols, values, strict=True):
            (p.text if align == "l" else p.right)(cx, y, value, size=8, bold=out and align == "r")
        y += ROW_H
    if not d.readings:
        p.text(MARGIN + 4, y, "No readings yet.", size=9)
    if len(d.readings) > MAX_ROWS:
        y += 6
        p.text(
            MARGIN,
            y,
            f"The first {MAX_ROWS:,} of {len(d.readings):,} readings are listed; "
            "the figures and chart above use them all.",
            size=8,
        )

    for i, page in enumerate(pages, start=1):
        page.line(MARGIN, PAGE_H - 36, PAGE_W - MARGIN, PAGE_H - 36, 0.4)
        page.text(MARGIN, PAGE_H - 24, f"Temperature log · {d.number} · {d.company[:40]}", size=7.5)
        page.right(PAGE_W - MARGIN, PAGE_H - 24, f"Page {i} of {len(pages)}", size=7.5)
    return _pdf(pages)
