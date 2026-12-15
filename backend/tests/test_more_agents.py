"""The stock, returns, orders, cold chain, inbox, account, credit and customs agents."""

import uuid
from datetime import date, timedelta
from decimal import Decimal

from httpx import AsyncClient
from sqlalchemy import select

from app.core.db import open_tenant_session, tenant_db_name, utcnow
from app.modules.billing.models import EntryKind, WalletEntry
from app.modules.billing.service import wallet
from app.modules.crm.models import Contact, Customer, CustomerContract
from app.modules.inbox.models import (
    Channel,
    Conversation,
    ConversationKind,
    Direction,
    Message,
)
from app.modules.iot.models import Device, Excursion
from app.modules.orders.models import ChannelOrder, SalesChannel
from app.modules.returns.models import ReturnRequest, ReturnStatus
from app.modules.shipments.models import Shipment, ShipmentStatus
from app.modules.warehouse.models import CycleCount
from tests.conftest import shipment_payload
from tests.test_returns import delivered_shipment
from tests.test_warehouse import product, receive, warehouse


async def _tenant(client: AsyncClient) -> uuid.UUID:
    return uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])


def _session(t: uuid.UUID):
    return open_tenant_session(tenant_db_name(t))


async def _run(client: AsyncClient, agent: str) -> list[dict]:
    resp = await client.post("/v1/agents/run", params={"agent": agent})
    assert resp.status_code == 200, resp.text
    items = await client.get("/v1/agents/suggestions", params={"agent": agent, "status": "all"})
    return items.json()["items"]


async def _guard(client: AsyncClient, agent: str, key: str, enabled: bool, value) -> None:
    resp = await client.put(
        f"/v1/agents/{agent}",
        json={"guardrails": {key: {"enabled": enabled, "value": str(value)}}},
    )
    assert resp.status_code == 200, resp.text


async def _shipment(client: AsyncClient, customer_id: str, **overrides) -> dict:
    resp = await client.post("/v1/shipments", json=shipment_payload(customer_id, **overrides))
    assert resp.status_code == 201, resp.text
    return resp.json()


async def _contact(t: uuid.UUID, customer_id: str) -> uuid.UUID:
    async with _session(t) as session:
        c = Contact(
            tenant_id=t,
            customer_id=uuid.UUID(customer_id),
            name="Maya Chen",
            email="maya@example.com",
            is_primary=True,
        )
        session.add(c)
        await session.commit()
        return c.id


async def test_every_new_agent_has_a_detail_page(client: AsyncClient):
    for agent in ("stock", "returns", "orders", "coldchain", "inbox", "account", "credit"):
        detail = await client.get(f"/v1/agents/{agent}")
        assert detail.status_code == 200, detail.text
        assert detail.json()["guardrails"]
    assert (await client.get("/v1/agents/customs")).status_code == 200
    # A fresh workspace has nothing for them to say.
    for agent in ("stock", "returns", "orders", "coldchain", "inbox", "account", "credit"):
        assert await _run(client, agent) == []


async def test_stock_agent_flags_low_stock_and_starts_a_count(
    client: AsyncClient, customer_id: str
):
    w = await warehouse(client)
    p = await product(client, customer_id, low_stock_at=5)
    await _guard(client, "stock", "min_due_bins", True, 3)
    items = await _run(client, "stock")
    low = next(s for s in items if s["kind"] == "low_stock")
    assert low["ref"] == "MUG-1" and "0 available" in low["title"]
    assert low["action"] == {} and low["href"] == "/warehouse?low=1&q=MUG-1"
    count = next(s for s in items if s["kind"] == "start_cycle_count")
    assert count["ref"] == "OAK" and "3 bins" in count["title"]
    assert count["action"] == {"type": "start_cycle_count", "warehouse_id": w["id"]}

    ok = await client.post(f"/v1/agents/suggestions/{count['id']}/approve")
    assert ok.status_code == 200, ok.text
    t = await _tenant(client)
    async with _session(t) as session:
        counts = list(await session.scalars(select(CycleCount)))
        assert len(counts) == 1 and counts[0].status == "open"

    # Restocked: the alert expires on the next run.
    await receive(client, p["id"], w["bins"]["A-01-01"], 20)
    items = await _run(client, "stock")
    assert next(s for s in items if s["kind"] == "low_stock")["status"] == "expired"


async def test_returns_agent_proposes_clear_returns_only(client: AsyncClient, customer_id: str):
    t = await _tenant(client)
    first = await delivered_shipment(client, customer_id)
    second = await delivered_shipment(client, customer_id)
    old = utcnow() - timedelta(hours=30)
    async with _session(t) as session:
        for n, (s, reason) in enumerate(((first, "damaged"), (second, "doesnt_fit"))):
            session.add(
                ReturnRequest(
                    tenant_id=t,
                    number=f"RMA-90{n}",
                    shipment_id=uuid.UUID(s["shipment_id"] if "shipment_id" in s else s["id"]),
                    status=ReturnStatus.REQUESTED,
                    reason=reason,
                    notes="Two cartons arrived crushed." if reason == "damaged" else "",
                    items=[{"quantity": 2}],
                    requested_by="customer",
                    created_at=old,
                )
            )
        await session.commit()
    items = {s["ref"]: s for s in await _run(client, "returns")}
    assert items["RMA-900"]["title"].startswith("Approve RMA-900")
    assert items["RMA-900"]["action"]["type"] == "approve_return"
    assert "label is still bought by a person" in items["RMA-900"]["body"]
    assert items["RMA-901"]["action"] == {}  # doesn't fit: a person decides

    ok = await client.post(f"/v1/agents/suggestions/{items['RMA-900']['id']}/approve")
    assert ok.status_code == 200, ok.text
    async with _session(t) as session:
        rr = await session.scalar(select(ReturnRequest).where(ReturnRequest.number == "RMA-900"))
        assert rr is not None and rr.status == ReturnStatus.APPROVED
        ret = await session.get(Shipment, rr.return_shipment_id)
        assert ret is not None and ret.label_created_at is None  # no label bought


async def test_orders_agent_flags_late_orders_and_sync_errors(
    client: AsyncClient, customer_id: str
):
    t = await _tenant(client)
    async with _session(t) as session:
        store = SalesChannel(
            tenant_id=t,
            platform="woocommerce",
            address="https://shop.example.com",
            name="Northgate shop",
            credentials_enc="x",
            customer_id=uuid.UUID(customer_id),
            origin_name="Oakland DC",
            origin_line1="1450 Maritime St",
            origin_city="Oakland",
            origin_region="CA",
            origin_postal_code="94607",
            last_error="401 Unauthorized",
        )
        session.add(store)
        await session.flush()
        for n, hours in ((1001, 72), (1002, 60), (1003, 2)):
            session.add(
                ChannelOrder(
                    tenant_id=t,
                    store_id=store.id,
                    external_id=str(n),
                    number=f"#{n}",
                    placed_at=utcnow() - timedelta(hours=hours),
                    items=[],
                )
            )
        await session.commit()
    items = {s["kind"]: s for s in await _run(client, "orders")}
    late = items["unshipped_orders"]
    assert late["title"] == "2 orders from Northgate shop not shipped"
    assert "#1001, #1002" in late["body"] and "#1003" not in late["body"]
    assert items["store_sync_error"]["title"] == "Northgate shop isn't syncing"


async def test_coldchain_agent_flags_excursions_and_drafts_an_email(
    client: AsyncClient, customer_id: str
):
    t = await _tenant(client)
    await _contact(t, customer_id)
    s = await _shipment(client, customer_id)
    async with _session(t) as session:
        load = await session.get(Shipment, uuid.UUID(s["id"]))
        assert load is not None
        load.status = ShipmentStatus.IN_TRANSIT
        load.temp_min_c, load.temp_max_c = Decimal("2"), Decimal("8")
        d = Device(
            tenant_id=t,
            name="Reefer 12 logger",
            shipment_id=load.id,
            offline_since=utcnow() - timedelta(minutes=20),
        )
        session.add(d)
        await session.flush()
        session.add(
            Excursion(
                tenant_id=t,
                shipment_id=load.id,
                device_id=d.id,
                direction="high",
                limit_c=Decimal("8"),
                worst_c=Decimal("11.5"),
                started_at=utcnow() - timedelta(minutes=45),
            )
        )
        await session.commit()
    items = {x["kind"]: x for x in await _run(client, "coldchain")}
    assert items["temperature_excursion"]["title"].endswith("is above its temperature range")
    assert "11.50 °C" in items["temperature_excursion"]["body"]
    mail = items["cold_chain_email"]
    assert mail["action"]["type"] == "email_customer" and mail["action"]["to"] == "maya@example.com"
    assert mail["level"] == "approve_first"
    assert "offline" in items["sensor_issue"]["title"]


async def test_inbox_agent_drafts_and_sends_a_reply(client: AsyncClient, customer_id: str):
    t = await _tenant(client)
    contact = await _contact(t, customer_id)
    async with _session(t) as session:
        c = Conversation(
            tenant_id=t,
            kind=ConversationKind.CUSTOMER,
            customer_id=uuid.UUID(customer_id),
            contact_id=contact,
            name="Maya Chen",
            subject="Where is my order?",
            channel=Channel.EMAIL,
            last_message_at=utcnow() - timedelta(hours=3),
            unread=True,
        )
        session.add(c)
        await session.flush()
        session.add(
            Message(
                tenant_id=t,
                conversation_id=c.id,
                direction=Direction.IN,
                author_name="Maya Chen",
                author_kind="customer",
                body="Hi, any news on my delivery?",
                sent_at=utcnow() - timedelta(hours=3),
            )
        )
        await session.commit()
        cid = c.id
    [draft] = await _run(client, "inbox")
    assert draft["kind"] == "reply_message" and draft["title"].startswith("Reply to Maya Chen")
    assert draft["action"]["subject"] == "Re: Where is my order?"
    ok = await client.post(
        f"/v1/agents/suggestions/{draft['id']}/approve",
        json={"body": "Hi Maya, it's on the truck today."},
    )
    assert ok.status_code == 200, ok.text
    async with _session(t) as session:
        sent = list(
            await session.scalars(
                select(Message).where(
                    Message.conversation_id == cid, Message.direction == Direction.OUT
                )
            )
        )
        assert [m.body for m in sent] == ["Hi Maya, it's on the truck today."]
    # We spoke last: nothing new to draft.
    assert (await client.post("/v1/agents/run", params={"agent": "inbox"})).json()["created"] == 0


async def test_account_agent_flags_renewals_and_low_health(client: AsyncClient, customer_id: str):
    t = await _tenant(client)
    async with _session(t) as session:
        session.add(
            CustomerContract(
                tenant_id=t,
                customer_id=uuid.UUID(customer_id),
                name="2026 rate agreement",
                renews_on=date.today() + timedelta(days=10),
            )
        )
        customer = await session.get(Customer, uuid.UUID(customer_id))
        assert customer is not None
        customer.health_score = 35  # worked out by Lanewise, not set through the API
        await session.commit()
    items = {s["kind"]: s for s in await _run(client, "account")}
    assert "2026 rate agreement renews in 10 days" in items["contract_renewal"]["title"]
    assert "health score 35" in items["account_at_risk"]["body"]


async def test_credit_agent_warns_only_when_labels_are_being_paid_for(client: AsyncClient):
    t = await _tenant(client)
    assert await _run(client, "credit") == []  # $0 but no paid labels: nothing to warn about
    async with _session(t) as session:
        w = await wallet(session, t)
        w.balance = Decimal("12.00")
        for _ in range(14):
            session.add(
                WalletEntry(
                    tenant_id=t,
                    kind=EntryKind.LABEL_FEE,
                    amount=Decimal("-3.00"),
                    balance_after=Decimal("12.00"),
                    description="Label",
                )
            )
        await session.commit()
    [warn] = await _run(client, "credit")
    assert warn["title"] == "Lanewise credit is $12.00: about 4 days left"
    assert "nothing is charged automatically" in warn["body"] and warn["action"] == {}


async def test_customs_agent_flags_cross_border_loads_without_paperwork(
    client: AsyncClient, customer_id: str
):
    await _guard(client, "customs", "lookahead_hours", False, 72)
    body = shipment_payload(customer_id)
    body["delivery"].update(
        {"country": "CA", "city": "Vancouver", "region": "BC", "postal_code": "V6B 1A1"}
    )
    s = (await client.post("/v1/shipments", json=body)).json()
    await _shipment(client, customer_id)  # domestic: ignored
    [flag] = await _run(client, "customs")
    assert flag["ref"] == s["number"] and flag["title"].endswith("has no customs declaration")
