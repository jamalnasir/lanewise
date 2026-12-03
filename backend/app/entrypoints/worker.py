"""Outbox relay worker: publishes unpublished outbox events from every company database.

Phase 0/1 logs events. Swapping `publish` for an aiokafka producer (MSK, Redpanda locally)
keeps the same at-least-once contract, so consumers must dedupe on event id.
With many companies, shard the tenant list across worker replicas (hash of tenant_id).
Run: python -m app.entrypoints.worker
"""

import asyncio
import logging

from sqlalchemy import select

import app.models  # noqa: F401
from app.core import platform
from app.core.db import control_sessionmaker, open_tenant_session, utcnow
from app.core.outbox import OutboxEvent
from app.modules.identity.models import Organization, TenantDatabase, TenantDbStatus

log = logging.getLogger("outbox-relay")


async def publish(db_name: str, event: OutboxEvent) -> None:
    log.info("publish db=%s topic=%s key=%s id=%s", db_name, event.topic, event.key, event.id)


async def active_tenant_databases() -> list[str]:
    async with control_sessionmaker()() as control:
        return list(
            await control.scalars(
                select(TenantDatabase.db_name).where(TenantDatabase.status == TenantDbStatus.ACTIVE)
            )
        )


async def relay_tenant(db_name: str, batch_size: int = 100) -> int:
    async with open_tenant_session(db_name) as session:
        rows = await session.scalars(
            select(OutboxEvent)
            .where(OutboxEvent.published_at.is_(None))
            .order_by(OutboxEvent.created_at)
            .limit(batch_size)
            .with_for_update(skip_locked=True)
        )
        events = list(rows)
        for event in events:
            await publish(db_name, event)
            event.published_at = utcnow()
        await session.commit()
        if events:
            await notify_people(session, events)
            await notify_portal_users(session, events)
            await queue_webhooks(session, events)
        return len(events)


async def queue_webhooks(session, events: list[OutboxEvent]) -> None:
    """Turns the events into deliveries for the company's webhook endpoints."""
    from app.modules.webhooks.service import enqueue

    try:
        await enqueue(session, events)
    except Exception:  # webhooks must not stop the relay
        log.exception("queueing webhooks failed")


async def deliver_webhooks_once() -> int:
    """Sends due webhook deliveries in every company database."""
    from app.modules.webhooks.service import deliver_due

    sent = 0
    for db_name in await active_tenant_databases():
        try:
            async with open_tenant_session(db_name) as session:
                sent += await deliver_due(session)
        except Exception:
            log.exception("webhook delivery failed for %s", db_name)
    return sent


async def sync_telematics_once() -> int:
    """Pulls the latest GPS / ELD readings for every connected provider in every company."""
    from app.modules.telematics.service import sync_due

    total = 0
    for db_name in await active_tenant_databases():
        try:
            async with open_tenant_session(db_name) as session:
                total += await sync_due(session, TELEMATICS_SYNC_SECONDS)
        except Exception:  # one company's failure must not stop the others
            log.exception("telematics sync failed for %s", db_name)
    return total


async def notify_people(session, events: list[OutboxEvent]) -> None:
    """Emails the people who asked to hear about these events (Settings → Notifications)."""
    from app.modules.workspace import notify

    try:
        async with control_sessionmaker()() as control:
            await notify.deliver(session, control, events[0].tenant_id, events)
    except Exception:  # a mail problem must not stop the relay
        log.exception("notifications failed")


async def notify_portal_users(session, events: list[OutboxEvent]) -> None:
    """Emails customer portal users about their shipments and requests (their own choices)."""
    from app.modules.portal import alerts

    try:
        async with control_sessionmaker()() as control:
            await alerts.deliver(session, control, events[0].tenant_id, events)
    except Exception:  # a mail problem must not stop the relay
        log.exception("portal alerts failed")


async def check_sensors_once() -> int:
    """Marks sensors on moving shipments that stopped reporting as offline, in every company."""
    from app.modules.iot.service import check_devices

    total = 0
    for db_name in await active_tenant_databases():
        try:
            async with open_tenant_session(db_name) as session:
                total += await check_devices(session)
        except Exception:  # one company's failure must not stop the others
            log.exception("sensor check failed for %s", db_name)
    return total


async def relay_once() -> int:
    total = 0
    for db_name in await active_tenant_databases():
        try:
            total += await relay_tenant(db_name)
        except Exception:  # one broken company database must not stop the others
            log.exception("relay failed for %s", db_name)
    return total


async def poll_tracking_once() -> int:
    """Refresh carrier tracking for labelled shipments in every company database."""
    from app.modules.shipments.labels import refresh_due_tracking

    total = 0
    for db_name in await active_tenant_databases():
        try:
            async with open_tenant_session(db_name) as session:
                total += await refresh_due_tracking(session)
        except Exception:  # one company's failure must not stop the others
            log.exception("tracking poll failed for %s", db_name)
    return total


async def sync_shopify_once() -> int:
    """Import new store orders (Shopify, WooCommerce, Magento) and retry failed tracking
    updates, in every company."""
    from app.core.config import get_settings
    from app.modules.orders.service import sync_due_stores
    from app.modules.warehouse.sync import sync_due as sync_stock

    total = 0
    for db_name in await active_tenant_databases():
        try:
            async with open_tenant_session(db_name) as session:
                total += await sync_due_stores(session, get_settings().shopify_sync_minutes)
                # After the import, so units on newly imported orders are already held back.
                await sync_stock(session)
        except Exception:  # one company's failure must not stop the others
            log.exception("store sync failed for %s", db_name)
    return total


async def send_reports_once() -> int:
    """Emails the scheduled reports that are due, in every company."""
    from app.modules.reports.service import send_due

    async with control_sessionmaker()() as control:
        rows = (
            await control.execute(
                select(TenantDatabase.db_name, TenantDatabase.tenant_id, Organization.name)
                .join(Organization, Organization.id == TenantDatabase.tenant_id)
                .where(TenantDatabase.status == TenantDbStatus.ACTIVE)
            )
        ).all()
        total = 0
        for db_name, tenant_id, company in rows:
            try:
                async with open_tenant_session(db_name) as session:
                    total += await send_due(session, control, tenant_id, company)
            except Exception:  # one company's failure must not stop the others
                log.exception("scheduled reports failed for %s", db_name)
        return total


async def scheduled_notifications_once() -> None:
    """Held digests, the daily operations brief and customers' weekly on-time reports."""
    from app.modules.crm.reports import send_weekly_reports
    from app.modules.portal import alerts as portal_alerts
    from app.modules.workspace import notify

    async with control_sessionmaker()() as control:
        rows = (
            await control.execute(
                select(TenantDatabase.db_name, TenantDatabase.tenant_id, Organization.name)
                .join(Organization, Organization.id == TenantDatabase.tenant_id)
                .where(TenantDatabase.status == TenantDbStatus.ACTIVE)
            )
        ).all()
        for db_name, tenant_id, company in rows:
            try:
                async with open_tenant_session(db_name) as session:
                    await notify.flush_digests(session, control, tenant_id)
                    await notify.send_daily_brief(session, control, tenant_id, company)
                    await send_weekly_reports(session, tenant_id, company)
                    await portal_alerts.low_stock(session, control, tenant_id)
            except Exception:  # one company's failure must not stop the others
                log.exception("scheduled notifications failed for %s", db_name)


async def run_agents_once() -> int:
    """Runs the AI agents for every company that has automatic runs on."""
    from app.modules.ai import agents
    from app.modules.workspace.service import customer_identity

    async with control_sessionmaker()() as control:
        rows = (
            await control.execute(
                select(TenantDatabase.db_name, TenantDatabase.tenant_id, Organization.name)
                .join(Organization, Organization.id == TenantDatabase.tenant_id)
                .where(TenantDatabase.status == TenantDbStatus.ACTIVE)
            )
        ).all()
    total = 0
    for db_name, tenant_id, company in rows:
        try:
            async with open_tenant_session(db_name) as session:
                if (await agents.get_settings_row(session, tenant_id)).auto_run:
                    sender, _ = await customer_identity(session, tenant_id, company)
                    total += (await agents.run(session, tenant_id, sender)).created
                else:
                    await session.commit()
        except Exception:  # one company's failure must not stop the others
            log.exception("agent run failed for %s", db_name)
    return total


TRACKING_CHECK_SECONDS = 300
WEBHOOK_CHECK_SECONDS = 5
SENSORS_CHECK_SECONDS = 300  # offline sensors are noticed within five minutes of their limit
TELEMATICS_SYNC_SECONDS = 120  # Samsara and Motive allow far more; two minutes is plenty
REPORTS_CHECK_SECONDS = 60  # scheduled reports go out within a minute of their time
AGENTS_CHECK_SECONDS = 900  # 15 minutes  # how often to look for shipments due a tracking refresh


PREDICTIONS_TRAIN_SECONDS = 24 * 3600  # retrain every company's delivery-time models daily
PREDICTIONS_SCORE_SECONDS = 900  # and update active shipments' predictions every 15 minutes


async def predictions_once(train: bool) -> None:
    """Retrains (daily) and re-scores shipments on their way, in every company."""
    from app.modules.predictions import scoring, training

    async with control_sessionmaker()() as control:
        companies = (
            await control.execute(
                select(TenantDatabase.tenant_id, TenantDatabase.db_name).where(
                    TenantDatabase.status == TenantDbStatus.ACTIVE
                )
            )
        ).all()
    for tenant_id, db_name in companies:
        try:
            async with open_tenant_session(db_name) as session:
                if train:
                    await training.train(session, tenant_id)
                await scoring.score_shipments(session, tenant_id)
        except Exception:  # one company's failure must not stop the others
            log.exception("predictions failed for %s", db_name)


REQUEST_LOG_PRUNE_SECONDS = 3600  # API request log rows older than 30 days are deleted hourly


async def prune_request_log_once() -> int:
    from app.modules.identity.api_usage import prune_request_log

    try:
        return await prune_request_log()
    except Exception:
        log.exception("pruning the API request log failed")
        return 0


async def main() -> None:
    logging.basicConfig(level=logging.INFO)
    platform.apply()  # before any outbound TLS connection is created
    last_tracking = 0.0
    last_agents = 0.0
    last_webhooks = 0.0
    last_telematics = 0.0
    last_reports = 0.0
    last_prune = 0.0
    last_train = 0.0
    last_score = 0.0
    last_sensors = 0.0
    loop = asyncio.get_running_loop()
    while True:
        if loop.time() - last_tracking >= TRACKING_CHECK_SECONDS:
            last_tracking = loop.time()
            refreshed = await poll_tracking_once()
            if refreshed:
                log.info("tracking refreshed for %d shipments", refreshed)
            await scheduled_notifications_once()
            imported = await sync_shopify_once()
            if imported:
                log.info("imported %d store orders", imported)
        if loop.time() - last_agents >= AGENTS_CHECK_SECONDS:
            last_agents = loop.time()
            made = await run_agents_once()
            if made:
                log.info("agents made %d suggestions", made)
        if loop.time() - last_reports >= REPORTS_CHECK_SECONDS:
            last_reports = loop.time()
            sent = await send_reports_once()
            if sent:
                log.info("sent %d scheduled report emails", sent)
        if loop.time() - last_telematics >= TELEMATICS_SYNC_SECONDS:
            last_telematics = loop.time()
            await sync_telematics_once()
        if loop.time() - last_sensors >= SENSORS_CHECK_SECONDS:
            last_sensors = loop.time()
            offline = await check_sensors_once()
            if offline:
                log.info("%d sensors went offline", offline)
        if loop.time() - last_score >= PREDICTIONS_SCORE_SECONDS:
            train = loop.time() - last_train >= PREDICTIONS_TRAIN_SECONDS
            last_score = loop.time()
            if train:
                last_train = loop.time()
            await predictions_once(train)
        if loop.time() - last_prune >= REQUEST_LOG_PRUNE_SECONDS:
            last_prune = loop.time()
            pruned = await prune_request_log_once()
            if pruned:
                log.info("pruned %d API request log rows", pruned)
        relayed = await relay_once()
        if loop.time() - last_webhooks >= WEBHOOK_CHECK_SECONDS:
            last_webhooks = loop.time()
            await deliver_webhooks_once()
        if relayed == 0:
            await asyncio.sleep(1)


if __name__ == "__main__":
    asyncio.run(main())
