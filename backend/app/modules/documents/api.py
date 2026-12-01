import base64
import binascii
import re
import uuid
from collections import Counter
from datetime import date, datetime
from typing import Literal

from fastapi import APIRouter, Depends, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_control_session, utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.core.storage import get_storage
from app.core.tenancy import TenantContext, get_tenant, get_tenant_session, require_role
from app.modules.documents.models import Document, DocumentKind, DocumentStatus
from app.modules.fleet import service as fleet
from app.modules.fleet.models import Driver, Vehicle
from app.modules.identity.models import OPERATOR_ROLES, User
from app.modules.shipments import service as shipments
from app.modules.shipments.models import Shipment

operators_only = require_role(OPERATOR_ROLES)
router = APIRouter(prefix="/v1/documents", tags=["documents"])

MAX_BYTES = 10 * 1024 * 1024
ALLOWED_TYPES = {
    "application/pdf": "pdf",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/heic": "heic",
}
EXPIRY_WARNING_DAYS = 30


class DocumentIn(BaseModel):
    kind: DocumentKind
    filename: str = Field(min_length=1, max_length=200)
    content_type: str = Field(description="PDF, JPEG, PNG, WebP or HEIC")
    data_base64: str = Field(description="The file, base64-encoded (max 10 MB)")
    shipment_id: uuid.UUID | None = None
    driver_id: uuid.UUID | None = None
    vehicle_id: uuid.UUID | None = None
    expires_on: date | None = None
    notes: str = Field(default="", max_length=500)


class DocumentPatch(BaseModel):
    status: DocumentStatus | None = None
    kind: DocumentKind | None = None
    expires_on: date | None = None
    notes: str | None = Field(default=None, max_length=500)


class DocumentOut(BaseModel):
    id: str
    source: Literal["upload", "label", "invoice"]
    kind: str
    filename: str
    content_type: str
    size_bytes: int | None
    status: str
    shipment_id: uuid.UUID | None
    shipment_number: str
    driver_id: uuid.UUID | None
    driver_name: str
    vehicle_id: uuid.UUID | None
    vehicle_code: str
    expires_on: date | None
    expiring: bool
    notes: str
    uploaded_by: str
    created_at: datetime
    download_path: str = Field(description="Web path that serves the file")


class DocumentsOut(BaseModel):
    items: list[DocumentOut]
    counts: dict[str, int]
    needs_review: int
    expiring: int


def _safe_name(name: str, ext: str) -> str:
    base = re.sub(r"[^\w.\- ]+", "_", name).strip(" ._")[:180] or "document"
    return base if base.lower().endswith(f".{ext}") else f"{base}.{ext}"


def _doc_out(d: Document, numbers: dict, drivers: dict, vehicles: dict, today: date) -> DocumentOut:
    expiring = d.expires_on is not None and (d.expires_on - today).days <= EXPIRY_WARNING_DAYS
    return DocumentOut(
        id=str(d.id),
        source="upload",
        kind=d.kind,
        filename=d.filename,
        content_type=d.content_type,
        size_bytes=d.size_bytes,
        status=d.status,
        shipment_id=d.shipment_id,
        shipment_number=numbers.get(d.shipment_id, ""),
        driver_id=d.driver_id,
        driver_name=drivers.get(d.driver_id, ""),
        vehicle_id=d.vehicle_id,
        vehicle_code=vehicles.get(d.vehicle_id, ""),
        expires_on=d.expires_on,
        expiring=expiring,
        notes=d.notes,
        uploaded_by=d.uploaded_by,
        created_at=d.created_at,
        download_path=f"/api/documents/{d.id}",
    )


async def _labels(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    shipment_id: uuid.UUID | None,
    customer_id: uuid.UUID | None = None,
):
    stmt = select(Shipment).where(
        Shipment.tenant_id == tenant_id,
        Shipment.label_key != "",
        Shipment.label_voided_at.is_(None),
    )
    if shipment_id:
        stmt = stmt.where(Shipment.id == shipment_id)
    if customer_id:
        stmt = stmt.where(Shipment.customer_id == customer_id)
    return list(await session.scalars(stmt.order_by(Shipment.label_created_at.desc()).limit(200)))


@router.get("", response_model=DocumentsOut)
async def list_documents(
    kind: str | None = None,
    shipment_id: uuid.UUID | None = None,
    driver_id: uuid.UUID | None = None,
    vehicle_id: uuid.UUID | None = None,
    customer_id: uuid.UUID | None = None,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
):
    """Uploaded documents plus the labels and commercial invoices Lanewise generated."""
    t = tenant.tenant_id
    today = utcnow().date()
    stmt = select(Document).where(Document.tenant_id == t)
    for col, val in (
        (Document.shipment_id, shipment_id),
        (Document.driver_id, driver_id),
        (Document.vehicle_id, vehicle_id),
    ):
        if val:
            stmt = stmt.where(col == val)
    if customer_id:  # documents on this customer's shipments
        theirs = select(Shipment.id).where(
            Shipment.tenant_id == t, Shipment.customer_id == customer_id
        )
        stmt = stmt.where(Document.shipment_id.in_(theirs))
    docs = list(await session.scalars(stmt.order_by(Document.created_at.desc()).limit(500)))
    ship_ids = {d.shipment_id for d in docs if d.shipment_id}
    numbers = (
        {
            s.id: s.number
            for s in await session.scalars(select(Shipment).where(Shipment.id.in_(ship_ids)))
        }
        if ship_ids
        else {}
    )
    drivers = {d.id: d.name for d in await fleet.list_drivers(session, t)}
    vehicles = {v.id: v.code for v in await fleet.list_vehicles(session, t)}

    items = [_doc_out(d, numbers, drivers, vehicles, today) for d in docs]
    if not driver_id and not vehicle_id:
        for s in await _labels(session, t, shipment_id, customer_id):
            common = dict(
                shipment_id=s.id,
                shipment_number=s.number,
                driver_id=s.driver_id,
                driver_name=s.driver_name,
                vehicle_id=s.vehicle_id,
                vehicle_code=vehicles.get(s.vehicle_id, ""),
                expires_on=None,
                expiring=False,
                notes="",
                uploaded_by="Lanewise",
                created_at=s.label_created_at or s.created_at,
                status="verified",
                size_bytes=None,
            )
            items.append(
                DocumentOut(
                    id=f"label:{s.id}",
                    source="label",
                    kind="shipping_label",
                    filename=f"{s.number}-{s.tracking_number}.{s.label_format.lower() or 'pdf'}",
                    content_type="application/pdf" if s.label_format != "ZPL" else "text/plain",
                    download_path=f"/api/labels/{s.id}",
                    **common,
                )
            )
            if s.customs_invoice_key:
                items.append(
                    DocumentOut(
                        id=f"invoice:{s.id}",
                        source="invoice",
                        kind="commercial_invoice",
                        filename=f"{s.number}-commercial-invoice.pdf",
                        content_type="application/pdf",
                        download_path=f"/api/invoices/{s.id}",
                        **common,
                    )
                )
    items.sort(key=lambda x: x.created_at, reverse=True)
    counts = Counter(i.kind for i in items)
    return DocumentsOut(
        items=[i for i in items if not kind or i.kind == kind],
        counts={"all": len(items), **counts},
        needs_review=sum(i.status == DocumentStatus.NEEDS_REVIEW for i in items),
        expiring=sum(i.expiring for i in items),
    )


@router.post("", response_model=DocumentOut, status_code=status.HTTP_201_CREATED)
async def upload(
    body: DocumentIn,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
    control: AsyncSession = Depends(get_control_session),
):
    t = tenant.tenant_id
    ext = ALLOWED_TYPES.get(body.content_type.lower())
    if ext is None:
        raise DomainError("Upload a PDF or a photo (JPEG, PNG, WebP or HEIC)")
    try:
        data = base64.b64decode(body.data_base64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise DomainError("The file couldn't be read") from exc
    if not data:
        raise DomainError("The file is empty")
    if len(data) > MAX_BYTES:
        raise DomainError("Files can be up to 10 MB")
    if body.shipment_id:
        await shipments.get_shipment(session, t, body.shipment_id)
    if body.driver_id:
        await fleet.get_driver(session, t, body.driver_id)
    if body.vehicle_id:
        await fleet.get_vehicle(session, t, body.vehicle_id)
    doc_id = uuid.uuid4()
    key = f"{t}/documents/{doc_id}.{ext}"
    await get_storage().put(key, data, body.content_type.lower())
    user = await control.get(User, tenant.user_id)
    d = Document(
        id=doc_id,
        tenant_id=t,
        kind=body.kind,
        filename=_safe_name(body.filename, ext),
        content_type=body.content_type.lower(),
        size_bytes=len(data),
        storage_key=key,
        shipment_id=body.shipment_id,
        driver_id=body.driver_id,
        vehicle_id=body.vehicle_id,
        expires_on=body.expires_on,
        notes=body.notes,
        uploaded_by=user.name if user else "",
    )
    session.add(d)
    record_event(session, t, "document.uploaded", str(d.id), {"kind": body.kind})
    await session.commit()
    shipment = await session.get(Shipment, d.shipment_id) if d.shipment_id else None
    driver = await session.get(Driver, d.driver_id) if d.driver_id else None
    vehicle = await session.get(Vehicle, d.vehicle_id) if d.vehicle_id else None
    return _doc_out(
        d,
        {shipment.id: shipment.number} if shipment else {},
        {driver.id: driver.name} if driver else {},
        {vehicle.id: vehicle.code} if vehicle else {},
        utcnow().date(),
    )


async def _get(session: AsyncSession, tenant_id: uuid.UUID, doc_id: uuid.UUID) -> Document:
    d = await session.scalar(
        select(Document).where(Document.tenant_id == tenant_id, Document.id == doc_id)
    )
    if d is None:
        raise NotFound("Document not found")
    return d


@router.get("/{doc_id}/file")
async def download(
    doc_id: uuid.UUID,
    tenant: TenantContext = Depends(get_tenant),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    d = await _get(session, tenant.tenant_id, doc_id)
    data = await get_storage().get(d.storage_key)
    return Response(
        data,
        media_type=d.content_type,
        headers={
            "Content-Disposition": f'inline; filename="{d.filename}"',
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.patch("/{doc_id}", status_code=status.HTTP_204_NO_CONTENT)
async def update(
    doc_id: uuid.UUID,
    body: DocumentPatch,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    d = await _get(session, tenant.tenant_id, doc_id)
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(d, k, v)
    record_event(session, tenant.tenant_id, "document.updated", str(d.id), {})
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{doc_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete(
    doc_id: uuid.UUID,
    tenant: TenantContext = Depends(operators_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    d = await _get(session, tenant.tenant_id, doc_id)
    await session.delete(d)  # the stored file is kept for the audit trail
    record_event(session, tenant.tenant_id, "document.deleted", str(doc_id), {"kind": d.kind})
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
