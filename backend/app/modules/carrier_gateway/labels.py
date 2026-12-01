"""Label images: carrier GIF -> printable 4x6 PDF, and labels for the built-in test carriers."""

import io

from PIL import Image, ImageDraw, ImageFont

DPI = 203  # thermal label printers
PAGE_W, PAGE_H = 4 * DPI, 6 * DPI  # 4x6 inches, portrait


def image_to_4x6_pdf(image_bytes: bytes) -> bytes:
    """Carriers often return landscape GIFs; rotate to portrait and fit a 4x6 page."""
    img = Image.open(io.BytesIO(image_bytes)).convert("L")
    if img.width > img.height:
        img = img.rotate(90, expand=True)
    img.thumbnail((PAGE_W, PAGE_H), Image.LANCZOS)
    page = Image.new("L", (PAGE_W, PAGE_H), 255)
    page.paste(img, ((PAGE_W - img.width) // 2, (PAGE_H - img.height) // 2))
    out = io.BytesIO()
    page.save(out, format="PDF", resolution=DPI)
    return out.getvalue()


def _font(size: int) -> ImageFont.ImageFont:
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # very old Pillow
        return ImageFont.load_default()


def _fake_barcode(draw: ImageDraw.ImageDraw, text: str, box: tuple[int, int, int, int]) -> None:
    """Visual stand-in for a barcode on test labels (not scannable)."""
    x0, y0, x1, y1 = box
    x = x0
    for ch in text:
        for bit in f"{ord(ch):08b}":
            w = 3 if bit == "1" else 1
            draw.rectangle([x, y0, x + w - 1, y1], fill=0)
            x += w + 2
            if x > x1:
                return


def test_label_pdf(
    *,
    carrier_name: str,
    service: str,
    tracking_number: str,
    from_lines: list[str],
    to_lines: list[str],
    reference: str,
    weight_lb: float,
) -> bytes:
    page = Image.new("L", (PAGE_W, PAGE_H), 255)
    d = ImageDraw.Draw(page)
    m = 28
    d.rectangle([m, m, PAGE_W - m, PAGE_H - m], outline=0, width=4)
    # Unmissable banner: these labels must never be mistaken for real ones.
    d.rectangle([m, m, PAGE_W - m, m + 56], fill=0)
    d.text((m + 20, m + 12), "TEST LABEL · NOT VALID FOR SHIPPING", font=_font(28), fill=255)
    d.text((m + 20, m + 72), carrier_name.replace(" (test)", "").upper(), font=_font(40), fill=0)
    d.text((m + 20, m + 122), f"{service}  ·  {weight_lb:g} LB", font=_font(26), fill=0)
    d.line([m, m + 166, PAGE_W - m, m + 166], fill=0, width=3)

    y = m + 184
    d.text((m + 20, y), "FROM", font=_font(22), fill=0)
    for i, line in enumerate(from_lines):
        d.text((m + 20, y + 30 + i * 30), line, font=_font(24), fill=0)
    y += 40 + 30 * max(len(from_lines), 3)
    d.line([m, y, PAGE_W - m, y], fill=0, width=2)
    d.text((m + 20, y + 20), "SHIP TO", font=_font(24), fill=0)
    for i, line in enumerate(to_lines):
        d.text((m + 20, y + 56 + i * 44), line, font=_font(38), fill=0)
    y += 80 + 44 * max(len(to_lines), 3)
    d.line([m, y, PAGE_W - m, y], fill=0, width=3)

    d.text((m + 20, y + 20), "TRACKING #", font=_font(22), fill=0)
    d.text((m + 20, y + 50), tracking_number, font=_font(40), fill=0)
    _fake_barcode(d, tracking_number, (m + 20, y + 110, PAGE_W - m - 20, y + 300))
    d.text((m + 20, PAGE_H - m - 60), f"Ref: {reference}", font=_font(24), fill=0)
    d.text(
        (m + 20, PAGE_H - m - 30),
        "Not valid for shipping. Lanewise test carrier.",
        font=_font(18),
        fill=0,
    )

    out = io.BytesIO()
    page.save(out, format="PDF", resolution=DPI)
    return out.getvalue()


def test_label_zpl(*, tracking_number: str, to_lines: list[str], service: str) -> bytes:
    lines = "".join(
        f"^FO50,{200 + i * 50}^A0N,40,40^FD{line}^FS" for i, line in enumerate(to_lines)
    )
    return (
        f"^XA^FO50,50^A0N,50,50^FDTEST LABEL - {service}^FS{lines}"
        f"^FO50,600^BCN,150,Y,N,N^FD{tracking_number}^FS^XZ"
    ).encode()
