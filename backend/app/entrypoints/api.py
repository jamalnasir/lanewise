from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

import app.models  # noqa: F401  (registers all tables)
from app.core import platform, versioning
from app.core.config import get_settings
from app.core.errors import install_error_handlers
from app.modules.ai.api import agents_router
from app.modules.ai.api import policy_router as ai_policy_router
from app.modules.ai.api import settings_router as ai_settings_router
from app.modules.billing.api import router as wallet_router
from app.modules.bookings.api import ROUTERS as booking_routers
from app.modules.carriers.api import router as carriers_router
from app.modules.crm.api import router as crm_router
from app.modules.crm.brief import router as crm_brief_router
from app.modules.customs.api import router as customs_router
from app.modules.dashboard.api import router as dashboard_router
from app.modules.dashboard.search import router as search_router
from app.modules.documents.api import router as documents_router
from app.modules.feedback.api import public_router as public_feedback_router
from app.modules.feedback.api import router as feedback_router
from app.modules.fleet.api import assignment_router, drivers_router, vehicles_router
from app.modules.fleet.maintenance_api import router as vehicle_maintenance_router
from app.modules.fleet.timeline import router as dispatch_timeline_router
from app.modules.identity import api_usage
from app.modules.identity.api import include_routers as include_identity_routers
from app.modules.identity.api_keys import router as api_keys_router
from app.modules.inbox.api import router as inbox_router
from app.modules.insights.analyst import router as analyst_router
from app.modules.insights.api import router as insights_router
from app.modules.insights.reported import router as reported_router
from app.modules.insights.rules import router as exception_rules_router
from app.modules.iot.api import ROUTERS as iot_routers
from app.modules.orders.api import channels_router, orders_router, stores_router
from app.modules.portal.api import ROUTERS as portal_routers
from app.modules.predictions.api import router as predictions_router
from app.modules.predictions.api import shipment_router as prediction_shipment_router
from app.modules.rating.api import router as rating_router
from app.modules.reports.api import router as reports_router
from app.modules.returns.api import public_router as public_returns_router
from app.modules.returns.api import router as returns_router
from app.modules.routeplans.api import router as route_plans_router
from app.modules.routing.api import router as routing_router
from app.modules.shipments.api import router as shipments_router
from app.modules.shipping_rules.api import router as shipping_rules_router
from app.modules.telematics.api import router as telematics_router
from app.modules.tracking.api import router as tracking_router
from app.modules.tracking.public import router as public_tracking_router
from app.modules.warehouse.api import ROUTERS as warehouse_routers
from app.modules.webhooks.api import router as webhooks_router
from app.modules.workspace.api import (
    audit_router,
    billing_router,
    company_router,
    notifications_router,
)


def create_app() -> FastAPI:
    platform.apply()  # before any outbound TLS connection is created
    settings = get_settings()
    app = FastAPI(
        title=settings.app_name,
        version="0.1.0",
        description="Multi-carrier shipping & logistics platform. All clients use /v1.",
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    install_error_handlers(app)
    api_usage.install(app)
    versioning.install(app)  # outermost: sees the version a key's auth filled in

    @app.get("/health", tags=["ops"])
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    include_identity_routers(app)
    for router in (
        dashboard_router,
        search_router,
        shipments_router,
        orders_router,
        drivers_router,
        vehicles_router,
        vehicle_maintenance_router,
        dispatch_timeline_router,
        assignment_router,
        returns_router,
        public_returns_router,
        stores_router,
        channels_router,
        crm_router,
        crm_brief_router,
        inbox_router,
        carriers_router,
        customs_router,
        rating_router,
        routing_router,
        route_plans_router,
        insights_router,
        exception_rules_router,
        analyst_router,
        reported_router,
        documents_router,
        tracking_router,
        public_tracking_router,
        feedback_router,
        public_feedback_router,
        ai_settings_router,
        ai_policy_router,
        agents_router,
        company_router,
        notifications_router,
        billing_router,
        audit_router,
        api_keys_router,
        webhooks_router,
        telematics_router,
        shipping_rules_router,
        reports_router,
        wallet_router,
        *warehouse_routers,
        predictions_router,
        *iot_routers,
        *booking_routers,
        *portal_routers,
        prediction_shipment_router,
    ):
        app.include_router(router)
    return app


app = create_app()
