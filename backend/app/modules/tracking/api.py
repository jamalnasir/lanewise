"""Carrier tracking webhooks.

In production this router runs in the separate `tracking-ingest` deployable, acknowledges fast,
verifies the carrier's signature, and enqueues; it is called inline here to keep Phase 0 simple.
Carrier webhooks don't say which company they belong to, so the tracking number is looked up in
the control database's tracking index first, then the owning company's database is opened.
"""

import uuid
from datetime import datetime

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_control_session, open_tenant_session
from app.modules.identity.provisioning import WorkspaceUnavailable, tenant_db_for
from app.modules.shipments import service as shipments
from app.modules.shipments.models import ShipmentStatus
from app.modules.shipments.state import can_transition
from app.modules.tracking.models import TrackingIndex
from app.modules.tracking.normalize import TrackingStatus, normalize_status

router = APIRouter(prefix="/v1/tracking", tags=["tracking"])

_TO_SHIPMENT_STATUS: dict[TrackingStatus, ShipmentStatus] = {
    TrackingStatus.PICKED_UP: ShipmentStatus.PICKED_UP,
    TrackingStatus.IN_TRANSIT: ShipmentStatus.IN_TRANSIT,
    TrackingStatus.OUT_FOR_DELIVERY: ShipmentStatus.OUT_FOR_DELIVERY,
    TrackingStatus.DELIVERED: ShipmentStatus.DELIVERED,
    TrackingStatus.EXCEPTION: ShipmentStatus.FAILED,
}


class CarrierWebhookIn(BaseModel):
    tracking_number: str
    code: str
    description: str = ""
    location: str = ""
    occurred_at: datetime | None = None


class WebhookAck(BaseModel):
    accepted: bool
    normalized_status: TrackingStatus
    applied: bool
    detail: str = ""


async def register_tracking_number(
    control: AsyncSession, tenant_id: uuid.UUID, tracking_number: str, carrier: str
) -> None:
    """Record which company owns a tracking number. Call when a label is bought."""
    control.add(
        TrackingIndex(tracking_number=tracking_number, carrier=carrier, tenant_id=tenant_id)
    )


@router.post("/webhooks/{carrier}", response_model=WebhookAck, status_code=202)
async def carrier_webhook(
    carrier: str, body: CarrierWebhookIn, control: AsyncSession = Depends(get_control_session)
) -> WebhookAck:
    normalized = normalize_status(carrier, body.code)
    unknown = WebhookAck(
        accepted=True, normalized_status=normalized, applied=False, detail="unknown tracking"
    )
    owner = await control.get(TrackingIndex, body.tracking_number)
    if owner is None:
        return unknown
    try:
        db_name = await tenant_db_for(control, owner.tenant_id)
    except WorkspaceUnavailable:
        return unknown

    async with open_tenant_session(db_name) as session:
        shipment = await shipments.find_by_tracking_number(session, body.tracking_number)
        if shipment is None:
            return unknown
        target = _TO_SHIPMENT_STATUS.get(normalized)
        if (
            target is None
            or target == shipment.status
            or not can_transition(shipment.status, target)
        ):
            # Duplicate or out-of-order events are expected from carriers; acknowledge them.
            return WebhookAck(
                accepted=True, normalized_status=normalized, applied=False, detail="no-op"
            )
        await shipments.transition(
            session, shipment.tenant_id, shipment, target, body.description, body.location
        )
    return WebhookAck(accepted=True, normalized_status=normalized, applied=True)
