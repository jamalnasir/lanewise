"""Imports every model so each metadata (and its Alembic tree) sees all of its tables.

ControlBase.metadata -> migrations/control (one shared database)
TenantBase.metadata  -> migrations/tenant  (applied to every company database)
"""

from app.core.db import ControlBase, TenantBase
from app.core.idempotency import IdempotencyRecord
from app.core.outbox import OutboxEvent
from app.modules.ai.models import AgentSuggestion, AISettings
from app.modules.carriers.models import CarrierAccount
from app.modules.crm.models import Contact, Customer
from app.modules.customs.models import CustomsDeclaration, CustomsItemRow
from app.modules.documents.models import Document
from app.modules.fleet.models import Driver, Vehicle
from app.modules.identity.models import (
    AuthEvent,
    AuthSession,
    Invitation,
    Membership,
    Organization,
    PasswordResetToken,
    RecoveryCode,
    TenantDatabase,
    User,
)
from app.modules.orders.models import ChannelOrder, ShopifyStore
from app.modules.returns.models import ReturnRequest
from app.modules.routeplans.models import RoutePlan, RouteStop
from app.modules.shipments.models import Shipment, ShipmentEvent
from app.modules.tracking.models import TrackingIndex
from app.modules.workspace.models import CompanyProfile, Location, NotificationPreference

CONTROL_MODELS = [
    AuthEvent,
    AuthSession,
    Invitation,
    Membership,
    Organization,
    PasswordResetToken,
    RecoveryCode,
    TenantDatabase,
    TrackingIndex,
    User,
]
TENANT_MODELS = [
    CompanyProfile,
    Location,
    NotificationPreference,
    AISettings,
    AgentSuggestion,
    CarrierAccount,
    ChannelOrder,
    Contact,
    Customer,
    CustomsDeclaration,
    CustomsItemRow,
    Document,
    Driver,
    IdempotencyRecord,
    OutboxEvent,
    ReturnRequest,
    RoutePlan,
    RouteStop,
    Shipment,
    ShipmentEvent,
    ShopifyStore,
    Vehicle,
]

__all__ = ["CONTROL_MODELS", "TENANT_MODELS", "ControlBase", "TenantBase"]
