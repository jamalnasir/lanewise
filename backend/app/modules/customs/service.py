"""Customs declarations: save, read, turn into the carrier-facing type, print the invoice."""

import uuid
from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import Conflict, DomainError
from app.core.outbox import record_event
from app.modules.carrier_gateway.base import Address, Customs, CustomsItem
from app.modules.carrier_gateway.customs import needs_customs_between
from app.modules.carrier_gateway.invoice import InvoiceParties, commercial_invoice_pdf
from app.modules.customs.models import CustomsDeclaration, CustomsItemRow
from app.modules.customs.schemas import CustomsIn, CustomsOut, ShipmentCustomsOut
from app.modules.shipments.models import Shipment


def required_for(shipment: Shipment) -> bool:
    return needs_customs_between(shipment.origin_country, shipment.destination_country)


def has_active_label(shipment: Shipment) -> bool:
    return bool(shipment.label_created_at and not shipment.label_voided_at)


async def get_declaration(
    session: AsyncSession, tenant_id: uuid.UUID, shipment_id: uuid.UUID
) -> CustomsDeclaration | None:
    return await session.scalar(
        select(CustomsDeclaration).where(
            CustomsDeclaration.tenant_id == tenant_id,
            CustomsDeclaration.shipment_id == shipment_id,
        )
    )


def to_out(d: CustomsDeclaration) -> CustomsOut:
    return CustomsOut(
        contents_type=d.contents_type,
        incoterm=d.incoterm,
        currency=d.currency,
        invoice_number=d.invoice_number,
        invoice_date=d.invoice_date,
        exporter_tax_id=d.exporter_tax_id,
        importer_tax_id=d.importer_tax_id,
        items=d.items,
        total_value=sum((i.unit_value * i.quantity for i in d.items), Decimal(0)),
        total_weight_lb=sum((i.weight_lb * i.quantity for i in d.items), Decimal(0)),
    )


async def shipment_customs(
    session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment
) -> ShipmentCustomsOut:
    d = await get_declaration(session, tenant_id, shipment.id)
    return ShipmentCustomsOut(
        required=required_for(shipment),
        locked=has_active_label(shipment),
        declaration=to_out(d) if d else None,
    )


async def save_declaration(
    session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment, body: CustomsIn
) -> ShipmentCustomsOut:
    if has_active_label(shipment):
        raise Conflict("The carrier already has this declaration. Void the label to change it.")
    if not required_for(shipment):
        raise DomainError("This shipment stays inside one customs territory; no declaration needed")
    d = await get_declaration(session, tenant_id, shipment.id)
    if d is None:
        d = CustomsDeclaration(tenant_id=tenant_id, shipment_id=shipment.id)
        session.add(d)
    d.contents_type = body.contents_type
    d.incoterm = body.incoterm
    d.currency = body.currency
    d.invoice_number = body.invoice_number.strip() or shipment.number
    d.invoice_date = body.invoice_date or datetime.now(UTC).date()
    d.exporter_tax_id = body.exporter_tax_id.strip()
    d.importer_tax_id = body.importer_tax_id.strip()
    d.items = [
        CustomsItemRow(
            tenant_id=tenant_id,
            position=n,
            description=i.description,
            quantity=i.quantity,
            unit_value=i.unit_value,
            weight_lb=i.weight_lb,
            origin_country=i.origin_country,
            hs_code=i.hs_code,
            sku=i.sku.strip(),
        )
        for n, i in enumerate(body.items, start=1)
    ]
    record_event(
        session,
        tenant_id,
        "customs.declared",
        str(shipment.id),
        {"number": shipment.number, "items": len(body.items), "currency": body.currency},
    )
    await session.commit()
    await session.refresh(d, ["items"])
    return await shipment_customs(session, tenant_id, shipment)


def to_customs(d: CustomsDeclaration) -> Customs:
    return Customs(
        contents_type=d.contents_type,
        incoterm=d.incoterm,
        currency=d.currency,
        invoice_number=d.invoice_number,
        invoice_date=d.invoice_date,
        exporter_tax_id=d.exporter_tax_id,
        importer_tax_id=d.importer_tax_id,
        items=tuple(
            CustomsItem(
                description=i.description,
                quantity=i.quantity,
                unit_value=i.unit_value,
                weight_lb=float(i.weight_lb),
                origin_country=i.origin_country,
                hs_code=i.hs_code,
                sku=i.sku,
            )
            for i in d.items
        ),
    )


async def customs_for(
    session: AsyncSession, tenant_id: uuid.UUID, shipment: Shipment
) -> Customs | None:
    """The declaration to send to carriers, or None for routes that need none."""
    if not required_for(shipment):
        return None
    d = await get_declaration(session, tenant_id, shipment.id)
    return to_customs(d) if d else None


def invoice_pdf(
    customs: Customs,
    shipment: Shipment,
    origin: Address,
    destination: Address,
    *,
    carrier: str = "",
    tracking_number: str = "",
) -> bytes:
    return commercial_invoice_pdf(
        customs,
        InvoiceParties(
            shipper=origin,
            receiver=destination,
            shipment_number=shipment.number,
            carrier=carrier,
            tracking_number=tracking_number,
        ),
    )
