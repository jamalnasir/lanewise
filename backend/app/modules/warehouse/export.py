"""Product export (CSV or Excel). The editable columns use the names the product import matches,
so a file can be exported, edited and imported again; the stock columns are marked read-only
and the import always skips them (stock changes go through receiving, moves and counts)."""

import csv
import io
from collections.abc import Sequence
from decimal import Decimal
from typing import Any

EDITABLE = [
    "SKU",
    "Product name",
    "Customer",
    "Barcode",
    "Weight (lb)",
    "Length (in)",
    "Width (in)",
    "Height (in)",
    "Unit value ($)",
    "HS code",
    "Country of origin",
    "Low stock at",
]
READ_ONLY = [
    "On hand (read-only)",
    "Reserved (read-only)",
    "Available (read-only)",
    "Bins (read-only)",
    "Kit parts (read-only)",
]
COLUMNS = EDITABLE + READ_ONLY


def _bins(p: Any) -> str:
    return "; ".join(f"{b.warehouse_code}/{b.bin_code} × {b.quantity}" for b in p.bins)


def _parts(p: Any) -> str:
    return " + ".join(f"{c.quantity} × {c.sku}" for c in p.components)


def rows(products: Sequence[Any]) -> list[list[Any]]:
    """One row per product (the API's product output), in COLUMNS order."""
    return [
        [
            p.sku,
            p.name,
            p.customer_name,
            p.barcode,
            p.weight_lb,
            p.length_in,
            p.width_in,
            p.height_in,
            p.unit_value,
            p.hs_code,
            p.origin_country,
            p.low_stock_at,
            p.on_hand,
            p.reserved,
            p.available,
            _bins(p),
            _parts(p),
        ]
        for p in sorted(products, key=lambda p: (p.customer_name.lower(), p.sku))
    ]


def _text(value: Any) -> str:
    """A cell as text that spreadsheet apps won't run as a formula."""
    s = str(value)
    return f"'{s}" if s[:1] in ("=", "+", "-", "@", "\t", "\r") else s


def to_csv(table: list[list[Any]]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(COLUMNS)
    for r in table:
        w.writerow([_text(v) for v in r])
    return buf.getvalue()


def to_xlsx(table: list[list[Any]]) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    ws = wb.active
    ws.title = "Products"
    ws.append(COLUMNS)
    grey = PatternFill("solid", fgColor="F1F1F4")
    for i, _ in enumerate(COLUMNS, start=1):
        cell = ws.cell(row=1, column=i)
        cell.font = Font(bold=True)
        if i > len(EDITABLE):
            cell.fill = grey
    for r in table:
        # Numbers stay numbers; text (barcodes keep their leading zeros) stays text.
        ws.append([v if isinstance(v, int | Decimal) else str(v) for v in r])
    for row in ws.iter_rows(min_row=2):
        for cell in row:
            if isinstance(cell.value, str):
                cell.data_type = "s"  # text, never a formula (no quote needed)
            if cell.column > len(EDITABLE):
                cell.fill = grey
    ws.freeze_panes = "B2"
    widths = [14, 32, 24, 16, 11, 11, 11, 11, 13, 11, 11, 12, 18, 18, 19, 28, 30]
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
