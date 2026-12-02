"""Webhook endpoints (Settings › Integrations › API and webhooks). Owners and admins only.

The signing secret (`whsec_...`) is shown when the endpoint is made and when it is rotated;
afterwards only its last characters are. "Send test" queues a `webhook.test` event that the
worker delivers like any other, so the delivery log shows exactly what happened.
"""

import secrets
import uuid
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crypto import seal, unseal
from app.core.db import utcnow
from app.core.errors import DomainError, NotFound
from app.core.outbox import record_event
from app.core.tenancy import TenantContext, get_tenant_session, require_role
from app.modules.identity.models import ADMIN_ROLES
from app.modules.webhooks.models import WebhookDelivery, WebhookEndpoint
from app.modules.webhooks.service import SECRET_PURPOSE, TOPICS, unsafe_url_reason

router = APIRouter(prefix="/v1/webhooks", tags=["webhooks"])
admin_only = require_role(ADMIN_ROLES)
MAX_ENDPOINTS = 10


class EndpointIn(BaseModel):
    url: str = Field(min_length=8, max_length=500)
    description: str = Field(default="", max_length=200)
    events: list[str] = Field(default_factory=lambda: ["*"], min_length=1, max_length=30)
    active: bool = True

    @field_validator("events")
    @classmethod
    def known(cls, v: list[str]) -> list[str]:
        bad = [e for e in v if e != "*" and e not in TOPICS]
        if bad:
            raise ValueError(f"Unknown events: {', '.join(bad)}")
        return sorted(set(v))


class EndpointPatch(BaseModel):
    url: str | None = Field(default=None, min_length=8, max_length=500)
    description: str | None = Field(default=None, max_length=200)
    events: list[str] | None = Field(default=None, min_length=1, max_length=30)
    active: bool | None = None

    @field_validator("events")
    @classmethod
    def known(cls, v: list[str] | None) -> list[str] | None:
        return None if v is None else EndpointIn.known(v)


class EndpointOut(BaseModel):
    id: uuid.UUID
    url: str
    description: str
    events: list[str]
    active: bool
    disabled_reason: str
    secret_hint: str  # last 4 characters
    created_at: datetime
    delivered_24h: int
    failed_24h: int
    last_delivery_at: datetime | None
    last_status_code: int | None


class EndpointCreated(EndpointOut):
    secret: str = Field(description="Shown once: store it to verify signatures")


class DeliveryOut(BaseModel):
    id: uuid.UUID
    event_id: str
    topic: str
    status: str
    attempts: int
    last_status_code: int | None
    last_error: str
    created_at: datetime
    delivered_at: datetime | None
    next_attempt_at: datetime | None


class TopicOut(BaseModel):
    topic: str
    description: str


def _new_secret() -> str:
    return "whsec_" + secrets.token_urlsafe(32)


async def _out(session: AsyncSession, ep: WebhookEndpoint) -> EndpointOut:
    day = utcnow() - timedelta(days=1)
    counts = dict(
        (
            await session.execute(
                select(WebhookDelivery.status, func.count())
                .where(WebhookDelivery.endpoint_id == ep.id, WebhookDelivery.created_at >= day)
                .group_by(WebhookDelivery.status)
            )
        ).all()
    )
    last = await session.scalar(
        select(WebhookDelivery)
        .where(WebhookDelivery.endpoint_id == ep.id, WebhookDelivery.attempts > 0)
        .order_by(WebhookDelivery.created_at.desc())
        .limit(1)
    )
    secret = unseal(ep.secret_enc, SECRET_PURPOSE)
    return EndpointOut(
        id=ep.id,
        url=ep.url,
        description=ep.description,
        events=ep.events or [],
        active=ep.active,
        disabled_reason=ep.disabled_reason,
        secret_hint=secret[-4:],
        created_at=ep.created_at,
        delivered_24h=counts.get("succeeded", 0),
        failed_24h=counts.get("failed", 0),
        last_delivery_at=(last.delivered_at or last.created_at) if last else None,
        last_status_code=last.last_status_code if last else None,
    )


async def _get(session: AsyncSession, t: uuid.UUID, eid: uuid.UUID) -> WebhookEndpoint:
    ep = await session.scalar(
        select(WebhookEndpoint).where(WebhookEndpoint.tenant_id == t, WebhookEndpoint.id == eid)
    )
    if ep is None:
        raise NotFound("Webhook endpoint not found")
    return ep


@router.get("/topics", response_model=list[TopicOut])
async def topics(_: TenantContext = Depends(admin_only)):
    return [TopicOut(topic=k, description=v) for k, v in TOPICS.items() if k != "webhook.test"]


@router.get("", response_model=list[EndpointOut])
async def list_endpoints(
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    rows = await session.scalars(
        select(WebhookEndpoint)
        .where(WebhookEndpoint.tenant_id == tenant.tenant_id)
        .order_by(WebhookEndpoint.created_at)
    )
    return [await _out(session, ep) for ep in rows]


@router.post("", response_model=EndpointCreated, status_code=status.HTTP_201_CREATED)
async def create_endpoint(
    body: EndpointIn,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    if reason := unsafe_url_reason(body.url):
        raise DomainError(reason)
    count = await session.scalar(
        select(func.count()).where(WebhookEndpoint.tenant_id == tenant.tenant_id)
    )
    if (count or 0) >= MAX_ENDPOINTS:
        raise DomainError(f"Up to {MAX_ENDPOINTS} endpoints per workspace")
    secret = _new_secret()
    ep = WebhookEndpoint(
        tenant_id=tenant.tenant_id,
        url=body.url.strip(),
        description=body.description.strip(),
        events=body.events,
        active=body.active,
        secret_enc=seal(secret, SECRET_PURPOSE),
    )
    session.add(ep)
    record_event(session, tenant.tenant_id, "webhook.created", str(ep.id), {"url": ep.url})
    await session.commit()
    return EndpointCreated(**(await _out(session, ep)).model_dump(), secret=secret)


@router.patch("/{endpoint_id}", response_model=EndpointOut)
async def update_endpoint(
    endpoint_id: uuid.UUID,
    body: EndpointPatch,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    ep = await _get(session, tenant.tenant_id, endpoint_id)
    changes = body.model_dump(exclude_unset=True)
    if "url" in changes and (reason := unsafe_url_reason(changes["url"])):
        raise DomainError(reason)
    for k, v in changes.items():
        setattr(ep, k, v.strip() if isinstance(v, str) else v)
    if changes.get("active"):
        ep.consecutive_failures, ep.disabled_reason = 0, ""
    record_event(
        session, tenant.tenant_id, "webhook.updated", str(ep.id), {"fields": list(changes)}
    )
    await session.commit()
    return await _out(session, ep)


@router.delete("/{endpoint_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_endpoint(
    endpoint_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
) -> Response:
    ep = await _get(session, tenant.tenant_id, endpoint_id)
    await session.delete(ep)
    record_event(session, tenant.tenant_id, "webhook.deleted", str(endpoint_id), {"url": ep.url})
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{endpoint_id}/rotate-secret", response_model=EndpointCreated)
async def rotate_secret(
    endpoint_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    ep = await _get(session, tenant.tenant_id, endpoint_id)
    secret = _new_secret()
    ep.secret_enc = seal(secret, SECRET_PURPOSE)
    record_event(session, tenant.tenant_id, "webhook.secret_rotated", str(ep.id), {})
    await session.commit()
    return EndpointCreated(**(await _out(session, ep)).model_dump(), secret=secret)


@router.post(
    "/{endpoint_id}/test", response_model=DeliveryOut, status_code=status.HTTP_202_ACCEPTED
)
async def send_test(
    endpoint_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    ep = await _get(session, tenant.tenant_id, endpoint_id)
    event_id = str(uuid.uuid4())
    d = WebhookDelivery(
        tenant_id=tenant.tenant_id,
        endpoint_id=ep.id,
        event_id=event_id,
        topic="webhook.test",
        body={
            "id": event_id,
            "type": "webhook.test",
            "created_at": utcnow().isoformat(),
            "data": {"message": "A test event from Lanewise. Your endpoint is reachable."},
        },
    )
    session.add(d)
    await session.commit()
    return _delivery_out(d)


def _delivery_out(d: WebhookDelivery) -> DeliveryOut:
    return DeliveryOut(
        id=d.id,
        event_id=d.event_id,
        topic=d.topic,
        status=d.status,
        attempts=d.attempts,
        last_status_code=d.last_status_code,
        last_error=d.last_error,
        created_at=d.created_at,
        delivered_at=d.delivered_at,
        next_attempt_at=d.next_attempt_at if d.status == "pending" else None,
    )


@router.get("/{endpoint_id}/deliveries", response_model=list[DeliveryOut])
async def deliveries(
    endpoint_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    await _get(session, tenant.tenant_id, endpoint_id)
    rows = await session.scalars(
        select(WebhookDelivery)
        .where(WebhookDelivery.endpoint_id == endpoint_id)
        .order_by(WebhookDelivery.created_at.desc())
        .limit(50)
    )
    return [_delivery_out(d) for d in rows]


@router.post("/deliveries/{delivery_id}/retry", response_model=DeliveryOut)
async def retry(
    delivery_id: uuid.UUID,
    tenant: TenantContext = Depends(admin_only),
    session: AsyncSession = Depends(get_tenant_session),
):
    d = await session.scalar(
        select(WebhookDelivery).where(
            WebhookDelivery.tenant_id == tenant.tenant_id, WebhookDelivery.id == delivery_id
        )
    )
    if d is None:
        raise NotFound("Delivery not found")
    d.status, d.next_attempt_at = "pending", utcnow()
    if d.attempts >= 7:
        d.attempts = 6  # one more try
    await session.commit()
    return _delivery_out(d)
