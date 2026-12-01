"""Commercial invoice PDF, drawn with a tiny built-in PDF writer (vector text, Helvetica).

Carriers that make their own invoice (DHL, FedEx, UPS) return it with the label and that copy
is kept; this one is used for test carriers, for printing before a label exists, and as a
fallback when a carrier returns none.
"""

from dataclasses import dataclass
from decimal import Decimal

from app.modules.carrier_gateway.base import Address, Customs

PAGE_W, PAGE_H = 612, 792  # US Letter, points
MARGIN = 44

CONTENTS_LABELS = {
    "merchandise": "Sale of goods",
    "gift": "Gift",
    "sample": "Commercial sample",
    "documents": "Documents",
    "returned_goods": "Returned goods",
    "repair": "Repair / warranty",
}


def _escape(text: str) -> str:
    text = text.encode("latin-1", "replace").decode("latin-1")
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


class _Page:
    def __init__(self) -> None:
        self.ops: list[str] = []

    def text(self, x: float, y: float, value: str, size: float = 9, bold: bool = False) -> None:
        font = "F2" if bold else "F1"
        self.ops.append(
            f"BT /{font} {size:g} Tf {x:.1f} {PAGE_H - y:.1f} Td ({_escape(value)}) Tj ET"
        )

    def right(self, x: float, y: float, value: str, size: float = 9, bold: bool = False) -> None:
        # Estimated Helvetica width: digits are 0.556 em, capitals up to 0.72 em.
        caps = sum(ch.isupper() for ch in value)
        width = (len(value) - caps) * 0.53 + caps * 0.68
        self.text(x - width * size, y, value, size, bold)

    def line(self, x1: float, y1: float, x2: float, y2: float, width: float = 0.6) -> None:
        self.ops.append(f"{width:g} w {x1:.1f} {PAGE_H - y1:.1f} m {x2:.1f} {PAGE_H - y2:.1f} l S")

    def box(self, x: float, y: float, w: float, h: float, gray: float) -> None:
        self.ops.append(f"{gray:g} g {x:.1f} {PAGE_H - y - h:.1f} {w:.1f} {h:.1f} re f 0 g")


def _pdf(pages: list[_Page]) -> bytes:
    objects: list[bytes] = []

    def add(body: str | bytes) -> int:
        objects.append(body.encode("latin-1") if isinstance(body, str) else body)
        return len(objects)

    catalog = add("")  # filled in below
    pages_id = add("")
    f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    f2 = add(
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"
    )
    kids = []
    for page in pages:
        stream = "\n".join(page.ops).encode("latin-1")
        content = add(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
        kids.append(
            add(
                f"<< /Type /Page /Parent {pages_id} 0 R /MediaBox [0 0 {PAGE_W} {PAGE_H}] "
                f"/Resources << /Font << /F1 {f1} 0 R /F2 {f2} 0 R >> >> /Contents {content} 0 R >>"
            )
        )
    objects[catalog - 1] = f"<< /Type /Catalog /Pages {pages_id} 0 R >>".encode()
    objects[pages_id - 1] = (
        f"<< /Type /Pages /Kids [{' '.join(f'{k} 0 R' for k in kids)}] /Count {len(kids)} >>"
    ).encode()

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for i, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += "".join(f"{o:010d} 00000 n \n" for o in offsets).encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root {catalog} 0 R >>\n".encode()
    out += f"startxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


@dataclass(frozen=True)
class InvoiceParties:
    shipper: Address
    receiver: Address
    shipment_number: str
    carrier: str = ""
    tracking_number: str = ""


def _money(value: Decimal, currency: str) -> str:
    return f"{value:,.2f} {currency}"


def _address_lines(a: Address) -> list[str]:
    lines = [a.company or a.name]
    if a.company and a.name:
        lines.append(f"Attn: {a.name}")
    lines += [a.line1, f"{a.city}, {a.region} {a.postal_code}".strip(" ,"), a.country or "US"]
    if a.phone:
        lines.append(f"Tel: {a.phone}")
    return [line for line in lines if line]


def commercial_invoice_pdf(customs: Customs, parties: InvoiceParties) -> bytes:
    pages = [_Page()]
    p = pages[0]
    cur = customs.currency
    p.text(MARGIN, 64, "COMMERCIAL INVOICE", size=18, bold=True)
    p.right(PAGE_W - MARGIN, 52, f"Invoice no. {customs.invoice_number}", size=10, bold=True)
    p.right(PAGE_W - MARGIN, 66, f"Date {customs.invoice_date.isoformat()}", size=9)
    p.right(PAGE_W - MARGIN, 80, f"Shipment {parties.shipment_number}", size=9)
    if parties.tracking_number:
        p.right(PAGE_W - MARGIN, 94, f"{parties.carrier.upper()} {parties.tracking_number}", size=9)
    p.line(MARGIN, 106, PAGE_W - MARGIN, 106, 1.2)

    col = (PAGE_W - 2 * MARGIN) / 2
    for i, (title, party, tax) in enumerate(
        [
            ("SHIPPER / EXPORTER", parties.shipper, customs.exporter_tax_id),
            ("RECEIVER / IMPORTER", parties.receiver, customs.importer_tax_id),
        ]
    ):
        x = MARGIN + i * col
        p.text(x, 126, title, size=8, bold=True)
        lines = _address_lines(party) + ([f"Tax ID: {tax}"] if tax else [])
        for j, line in enumerate(lines):
            p.text(x, 142 + j * 13, line[:52], size=9.5)

    y = 240
    facts = [
        ("Reason for export", CONTENTS_LABELS.get(customs.contents_type, customs.contents_type)),
        ("Terms of sale (Incoterm)", customs.incoterm),
        (
            "Duties and taxes paid by",
            "Shipper" if customs.incoterm == "DDP" else "Receiver",
        ),
        ("Currency", cur),
    ]
    for i, (label, value) in enumerate(facts):
        x = MARGIN + i * ((PAGE_W - 2 * MARGIN) / 4)
        p.text(x, y, label, size=7.5, bold=True)
        p.text(x, y + 14, value, size=9.5)

    # Line items
    cols = [
        (MARGIN + 4, "Description", "l"),
        (MARGIN + 238, "HS code", "l"),
        (MARGIN + 312, "Origin", "l"),
        (MARGIN + 388, "Qty", "r"),
        (MARGIN + 432, "Weight lb", "r"),
        (MARGIN + 478, "Unit value", "r"),
        (PAGE_W - MARGIN - 4, "Total", "r"),
    ]
    y = 286

    def header(page: _Page, top: float) -> None:
        page.box(MARGIN, top - 12, PAGE_W - 2 * MARGIN, 18, 0.92)
        for x, title, align in cols:
            (page.text if align == "l" else page.right)(x, top, title, size=8, bold=True)

    header(p, y)
    y += 22
    for item in customs.items:
        if y > PAGE_H - 170:
            p = _Page()
            pages.append(p)
            y = 70
            header(p, y)
            y += 22
        values = [
            item.description[:44],
            item.hs_code or "-",
            item.origin_country,
            str(item.quantity),
            f"{item.weight_lb * item.quantity:g}",
            f"{item.unit_value:,.2f}",
            f"{item.total_value:,.2f}",
        ]
        for (x, _, align), value in zip(cols, values, strict=True):
            (p.text if align == "l" else p.right)(x, y, value, size=9)
        y += 16
        p.line(MARGIN, y - 10, PAGE_W - MARGIN, y - 10, 0.3)

    y += 8
    p.right(PAGE_W - MARGIN - 4, y, f"Total value  {_money(customs.total_value, cur)}", 10.5, True)
    p.right(
        PAGE_W - MARGIN - 4,
        y + 16,
        f"Total items {sum(i.quantity for i in customs.items)}  ·  "
        f"net weight {customs.total_weight_lb:g} lb",
        size=9,
    )
    y += 56
    p.text(
        MARGIN,
        y,
        "I declare that the information on this invoice is true and correct, and that the "
        "contents of this shipment are as stated above.",
        size=8.5,
    )
    p.line(MARGIN, y + 46, MARGIN + 220, y + 46)
    p.text(MARGIN, y + 58, "Signature", size=8)
    p.line(MARGIN + 260, y + 46, MARGIN + 400, y + 46)
    p.text(MARGIN + 260, y + 58, "Date", size=8)
    for i, page in enumerate(pages, start=1):
        page.text(MARGIN, PAGE_H - 30, f"Generated by Lanewise · page {i} of {len(pages)}", size=7)
    return _pdf(pages)
