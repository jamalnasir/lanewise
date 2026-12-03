"""Imports every model so each metadata (and its Alembic tree) sees all of its tables.

ControlBase.metadata -> migrations/control (one shared database)
TenantBase.metadata  -> migrations/tenant  (applied to every company database)
"""

from app.core.db import ControlBase, TenantBase
from app.core.idempotency import IdempotencyRecord
from app.core.outbox import OutboxEvent
from app.modules.ai.models import AgentSuggestion, AISettings
from app.modules.billing.models import Wallet, WalletEntry
from app.modules.bookings.models import BookingRequest
from app.modules.carriers.models import CarrierAccount
from app.modules.crm.models import Contact, Customer, CustomerContract, CustomerLocation
from app.modules.customs.models import CustomsDeclaration, CustomsItemRow
from app.modules.documents.models import Document
from app.modules.feedback.models import DeliveryFeedback
from app.modules.fleet.maintenance import FuelLog, ServiceRecord
from app.modules.fleet.models import Driver, Vehicle
from app.modules.identity.models import (
    ApiKey,
    ApiKeyUsage,
    ApiRequest,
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
from app.modules.inbox.models import Conversation, Message, MessageTemplate
from app.modules.insights.models import ExceptionRule, ReportedException
from app.modules.iot.models import Device, DeviceKey, Excursion, Reading
from app.modules.orders.models import ChannelOrder, SalesChannel
from app.modules.portal.models import PortalRecoveryCode, PortalSession, PortalToken, PortalUser
from app.modules.predictions.models import MlModel, PredictionSettings
from app.modules.reports.models import ScheduledReport
from app.modules.returns.models import ReturnRequest
from app.modules.routeplans.models import RoutePlan, RouteStop
from app.modules.shipments.models import Shipment, ShipmentEvent
from app.modules.shipping_rules.models import ShippingRule
from app.modules.telematics.models import DriverHos, TelematicsConnection, VehiclePosition
from app.modules.tracking.models import TrackingIndex
from app.modules.warehouse.models import (
    Bin,
    ChannelStock,
    CountLine,
    CycleCount,
    KitComponent,
    ProductImport,
    Movement,
    PickLine,
    PickList,
    Product,
    StockLevel,
    Warehouse,
)
from app.modules.webhooks.models import WebhookDelivery, WebhookEndpoint
from app.modules.workspace.models import CompanyProfile, Location, NotificationPreference

CONTROL_MODELS = [
    DeviceKey,
    PortalUser,
    PortalSession,
    PortalToken,
    PortalRecoveryCode,
    ApiKey,
    ApiKeyUsage,
    ApiRequest,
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
    BookingRequest,
    Location,
    NotificationPreference,
    AISettings,
    AgentSuggestion,
    CarrierAccount,
    ChannelOrder,
    Contact,
    Conversation,
    Customer,
    CustomerContract,
    CustomerLocation,
    CustomsDeclaration,
    CustomsItemRow,
    Document,
    DeliveryFeedback,
    Driver,
    ExceptionRule,
    ReportedException,
    FuelLog,
    IdempotencyRecord,
    Message,
    MessageTemplate,
    OutboxEvent,
    ReturnRequest,
    RoutePlan,
    RouteStop,
    Shipment,
    ShipmentEvent,
    SalesChannel,
    Vehicle,
    ServiceRecord,
    WebhookDelivery,
    WebhookEndpoint,
    TelematicsConnection,
    VehiclePosition,
    DriverHos,
    ShippingRule,
    ScheduledReport,
    Wallet,
    WalletEntry,
    Warehouse,
    Bin,
    Product,
    StockLevel,
    KitComponent,
    ProductImport,
    Movement,
    PickList,
    PickLine,
    CycleCount,
    CountLine,
    ChannelStock,
    MlModel,
    PredictionSettings,
    Device,
    Reading,
    Excursion,
]

__all__ = ["CONTROL_MODELS", "TENANT_MODELS", "ControlBase", "TenantBase"]
