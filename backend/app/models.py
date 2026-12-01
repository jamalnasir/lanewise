"""Imports every module's models so SQLAlchemy metadata (and Alembic) sees all tables."""

from app.core.db import Base
from app.core.idempotency import IdempotencyRecord
from app.core.outbox import OutboxEvent
from app.modules.crm.models import Contact, Customer
from app.modules.shipments.models import Shipment, ShipmentEvent

__all__ = [
    "Base",
    "Contact",
    "Customer",
    "IdempotencyRecord",
    "OutboxEvent",
    "Shipment",
    "ShipmentEvent",
]

# Tables protected by Postgres Row-Level Security on tenant_id.
TENANT_TABLES = [
    "customers",
    "contacts",
    "shipments",
    "shipment_events",
    "outbox_events",
    "idempotency_keys",
]
