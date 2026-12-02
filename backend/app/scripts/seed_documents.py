"""Demo documents: bills of lading, PODs, invoices, rate confirmations, receipts, photos and
driver and vehicle papers, each with a real (small) file so it opens and downloads.

The PDFs are one-page text documents made here; the photos are plain generated PNGs. Every
figure printed on them comes from the shipment, driver or vehicle it belongs to.
"""

import random
import struct
import uuid
import zlib
from datetime import datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import utcnow
from app.core.storage import get_storage
from app.modules.documents.models import Document, DocumentKind, DocumentStatus
from app.modules.fleet.models import Driver, Vehicle
from app.modules.shipments.models import Shipment, ShipmentStatus

OFFICE = ["Sarah Lin", "Priya Natarajan", "James Whitaker"]


def _pdf(title: str, lines: list[str]) -> bytes:
    """A valid one-page PDF showing a title and some lines of text."""

    def esc(t: str) -> str:
        t = t.encode("latin-1", "replace").decode("latin-1")
        return t.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    text = [f"BT /F1 20 Tf 56 770 Td ({esc(title)}) Tj ET"]
    y = 730
    for line in lines:
        text.append(f"BT /F1 11 Tf 56 {y} Td ({esc(line)}) Tj ET")
        y -= 18
    stream = "\n".join(text).encode("latin-1")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
        b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, obj in enumerate(objects, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + obj + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    for off in offsets:
        out += b"%010d 00000 n \n" % off
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (
        len(objects) + 1,
        xref,
    )
    return bytes(out)


def _png(seed: int, w: int = 320, h: int = 240) -> bytes:
    """A plain generated picture (soft gradient), standing in for a photo."""
    rng = random.Random(seed)
    r0, g0, b0 = rng.randint(90, 200), rng.randint(90, 200), rng.randint(90, 200)
    rows = bytearray()
    for y in range(h):
        rows.append(0)
        for x in range(w):
            k = (x + y) / (w + h)
            rows += bytes(
                (int(r0 * (1 - k) + 60 * k), int(g0 * (1 - k) + 60 * k), int(b0 * (1 - k) + 70 * k))
            )

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(bytes(rows), 6))
        + chunk(b"IEND", b"")
    )


async def seed_documents(session: AsyncSession, tenant_id: uuid.UUID) -> int:
    rng = random.Random(7)
    await session.execute(delete(Document).where(Document.tenant_id == tenant_id))
    storage = get_storage()
    now = utcnow()
    ships = list(
        await session.scalars(
            select(Shipment).where(Shipment.tenant_id == tenant_id).order_by(Shipment.number)
        )
    )
    drivers = list(await session.scalars(select(Driver).where(Driver.tenant_id == tenant_id)))
    vehicles = list(await session.scalars(select(Vehicle).where(Vehicle.tenant_id == tenant_id)))
    by_name = {d.name: d for d in drivers}
    docs: list[tuple[Document, bytes]] = []

    def add(
        kind: DocumentKind,
        filename: str,
        data: bytes,
        when: datetime,
        *,
        status: DocumentStatus = DocumentStatus.VERIFIED,
        shipment: Shipment | None = None,
        driver: Driver | None = None,
        vehicle: Vehicle | None = None,
        by: str = "",
        notes: str = "",
        expires=None,
    ) -> None:
        png = filename.endswith(".png")
        d = Document(
            id=uuid.uuid4(),
            tenant_id=tenant_id,
            kind=kind,
            filename=filename,
            content_type="image/png" if png else "application/pdf",
            size_bytes=len(data),
            status=status,
            shipment_id=shipment.id if shipment else None,
            driver_id=driver.id
            if driver
            else (shipment.driver_id if shipment and shipment.driver_id else None),
            vehicle_id=vehicle.id if vehicle else None,
            expires_on=expires,
            notes=notes,
            uploaded_by=by,
            created_at=when,
            updated_at=when,
        )
        d.storage_key = f"{tenant_id}/documents/{d.id}.{'png' if png else 'pdf'}"
        docs.append((d, data))

    def bol(s: Shipment) -> bytes:
        return _pdf(
            f"Bill of lading {s.number}",
            [
                f"Shipper: {s.origin_name}, {s.origin_city}",
                f"Consignee: {s.destination_name}, {s.destination_city}",
                f"Pallets: {s.pallets}    Weight: {s.weight_lb:,} lb",
                f"Pickup window: {s.pickup_window_start:%b %d %Y %H:%M} UTC",
                f"Carrier: {s.carrier or 'Own fleet'}    Driver: {s.driver_name or '-'}",
            ],
        )

    active = [
        s
        for s in ships
        if s.status
        in (ShipmentStatus.PICKED_UP, ShipmentStatus.IN_TRANSIT, ShipmentStatus.OUT_FOR_DELIVERY)
    ]
    delivered = sorted(
        (s for s in ships if s.status == ShipmentStatus.DELIVERED),
        key=lambda s: s.delivery_window_start,
        reverse=True,
    )
    recent = [s for s in delivered if s.delivery_window_start >= now - timedelta(days=7)]
    failed = [s for s in ships if s.status == ShipmentStatus.FAILED]

    # Bills of lading: every load on the road but two, uploaded at pickup.
    for i, s in enumerate(active):
        if i in (3, 11):
            continue
        status = DocumentStatus.NEEDS_REVIEW if i in (1, 7) else DocumentStatus.VERIFIED
        add(
            DocumentKind.BILL_OF_LADING,
            f"BOL_{s.number}.pdf",
            bol(s),
            s.pickup_window_start + timedelta(minutes=rng.randint(5, 40)),
            status=status,
            shipment=s,
            by=s.driver_name or rng.choice(OFFICE),
        )
    # Delivered this week: BOL, POD (a few missing, two requested), and the invoice.
    for i, s in enumerate(recent):
        add(
            DocumentKind.BILL_OF_LADING,
            f"BOL_{s.number}.pdf",
            bol(s),
            s.pickup_window_start + timedelta(minutes=rng.randint(5, 40)),
            shipment=s,
            by=s.driver_name or rng.choice(OFFICE),
        )
        done = s.delivery_window_start + timedelta(minutes=s.delay_minutes + rng.randint(5, 50))
        if i in (2, 9):
            add(
                DocumentKind.PROOF_OF_DELIVERY,
                f"POD_{s.number}",
                b"",
                done + timedelta(hours=2),
                status=DocumentStatus.REQUESTED,
                shipment=s,
                notes=f"Requested from {s.driver_name or 'the driver'} by Sarah Lin",
            )
        elif i not in (5, 14):
            photo = i % 3 == 0
            add(
                DocumentKind.PROOF_OF_DELIVERY,
                f"POD_{s.number}.{'png' if photo else 'pdf'}",
                _png(i)
                if photo
                else _pdf(
                    f"Proof of delivery {s.number}",
                    [
                        f"Delivered to {s.destination_name}, {s.destination_city}",
                        f"Received {done:%b %d %Y %H:%M} UTC",
                        f"Pallets received: {s.pallets}",
                        "Signed by the receiver",
                    ],
                ),
                done,
                status=DocumentStatus.NEEDS_REVIEW if i in (1, 6) else DocumentStatus.VERIFIED,
                shipment=s,
                by=s.driver_name or rng.choice(OFFICE),
            )
        if i % 2 == 0 and s.rate_amount:
            add(
                DocumentKind.INVOICE,
                f"INV-{20900 + i}_{s.number}.pdf",
                _pdf(
                    f"Invoice INV-{20900 + i}",
                    [
                        f"Shipment {s.number}: {s.origin_city} to {s.destination_city}",
                        f"{s.distance_mi:.0f} mi, {s.pallets} pallets",
                        f"Amount due: ${s.rate_amount:,.2f}",
                        "Terms: net 30",
                    ],
                ),
                done + timedelta(hours=3),
                shipment=s,
                by="Priya Natarajan",
            )
    # Rate confirmations for loads booked ahead; one doesn't match the booked rate.
    upcoming = [
        s for s in ships if s.status in (ShipmentStatus.BOOKED, ShipmentStatus.ASSIGNED)
    ] + active[:8]
    for i, s in enumerate(upcoming):
        if not s.rate_amount:
            continue
        shown = s.rate_amount + (45 if i == 1 else 0)
        add(
            DocumentKind.RATE_CONFIRMATION,
            f"RateConf_{s.number}.pdf",
            _pdf(
                f"Rate confirmation {s.number}",
                [
                    f"Lane: {s.origin_city} to {s.destination_city}",
                    f"Agreed rate: ${shown:,.2f}",
                    f"Pickup: {s.pickup_window_start:%b %d %Y}",
                ],
            ),
            s.created_at + timedelta(minutes=30),
            status=DocumentStatus.NEEDS_REVIEW if i == 1 else DocumentStatus.VERIFIED,
            shipment=s,
            by="James Whitaker",
            notes=f"Shows ${shown:,.2f}; booked at ${s.rate_amount:,.2f}" if i == 1 else "",
        )
    # Receipts from the road and photos from the failed deliveries.
    for i, s in enumerate(active[2:7]):
        fee = rng.choice([45, 65, 85, 120])
        what = rng.choice(["Lumper", "Scale ticket", "Parking"])
        add(
            DocumentKind.RECEIPT,
            f"{what.replace(' ', '_')}_receipt_{s.number}.png",
            _png(100 + i),
            s.pickup_window_start + timedelta(hours=1),
            status=DocumentStatus.NEEDS_REVIEW if i < 2 else DocumentStatus.VERIFIED,
            shipment=s,
            by=s.driver_name or rng.choice(OFFICE),
            notes=f"{what} ${fee}",
        )
    for i, s in enumerate(failed):
        add(
            DocumentKind.PHOTO,
            f"Dock_photo_{s.number}.png",
            _png(200 + i),
            s.updated_at or now,
            shipment=s,
            by=s.driver_name or rng.choice(OFFICE),
            notes=s.status_note,
        )
    # Driver papers: licence and medical card, with their real expiry dates.
    for d in drivers:
        for label, when, short in (
            ("Commercial driver licence", d.license_expires_on, "CDL"),
            ("Medical card", d.medical_expires_on, "Medical_card"),
        ):
            if when is None:
                continue
            add(
                DocumentKind.DRIVER_DOCUMENT,
                f"{short}_{d.name.replace(' ', '_')}.pdf",
                _pdf(label, [d.name, f"Expires {when:%b %d %Y}"]),
                now - timedelta(days=rng.randint(20, 300), hours=rng.randint(0, 8)),
                driver=d,
                by="Sarah Lin",
                expires=when,
            )
    # Vehicle papers: registration and insurance.
    for v in vehicles:
        for label, when, short in (
            ("Registration", v.registration_expires_on, "Registration"),
            ("Insurance certificate", v.insurance_expires_on, "Insurance"),
        ):
            if when is None:
                continue
            add(
                DocumentKind.VEHICLE_DOCUMENT,
                f"{short}_{v.code}.pdf",
                _pdf(f"{label} {v.code}", [f"{v.make} {v.model}", f"Expires {when:%b %d %Y}"]),
                now - timedelta(days=rng.randint(30, 340)),
                vehicle=v,
                by="Sarah Lin",
                expires=when,
            )

    for d, data in docs:
        if data:
            await storage.put(d.storage_key, data, d.content_type)
        else:  # requested: no file yet
            d.storage_key, d.content_type, d.size_bytes = "", "", 0
            if d.shipment_id and not d.driver_id:
                s = next(x for x in ships if x.id == d.shipment_id)
                d.driver_id = by_name[s.driver_name].id if s.driver_name in by_name else None
        session.add(d)
    await session.commit()
    print(f"seeded {len(docs)} documents")
    return len(docs)
