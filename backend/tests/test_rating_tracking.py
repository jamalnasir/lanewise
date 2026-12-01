from decimal import Decimal

from httpx import AsyncClient
from sqlalchemy import update

from app.modules.carrier_gateway.adapters.mock import MockCarrier
from app.modules.carrier_gateway.base import Address, CarrierError, Parcel, RateRequest
from app.modules.rating.service import shop_rates
from app.modules.shipments.models import Shipment
from app.modules.tracking.normalize import TrackingStatus, normalize_status
from tests.conftest import shipment_payload

REQUEST = RateRequest(
    origin=Address("Oakland", "CA", "94607"),
    destination=Address("San Jose", "CA", "95112"),
    parcels=(Parcel(weight_lb=500),),
)


class FailingCarrier(MockCarrier):
    async def rate(self, request):
        raise CarrierError(self.code, "auth failed")


async def test_rate_shop_sorted_and_isolates_failures():
    fast = MockCarrier("fast", "Fast", {"Ground": (Decimal("1.0"), 3)})
    slow = MockCarrier("slow", "Slow", {"Ground": (Decimal("1.0"), 3)}, latency_s=1.0)
    broken = FailingCarrier("broken", "Broken", {})
    result = await shop_rates([fast, slow, broken], REQUEST, timeout_s=0.2)

    assert [q.carrier for q in result.quotes] == ["fast"]
    reasons = {f.carrier: f.reason for f in result.failures}
    assert "timed out" in reasons["slow"]
    assert "auth failed" in reasons["broken"]


async def test_rate_shop_endpoint(client: AsyncClient):
    body = {
        "origin": {"city": "Oakland", "region": "CA", "postal_code": "94607"},
        "destination": {"city": "San Jose", "region": "CA", "postal_code": "95112"},
        "parcels": [{"weight_lb": 500}],
    }
    resp = await client.post("/v1/rates", json=body)
    assert resp.status_code == 200
    amounts = [float(q["amount"]) for q in resp.json()["quotes"]]
    assert amounts and amounts == sorted(amounts)


def test_normalize_status():
    assert normalize_status("anything", "dl") == TrackingStatus.DELIVERED
    assert normalize_status("anything", "??") == TrackingStatus.UNKNOWN


async def test_tracking_webhook_moves_shipment(client: AsyncClient, customer_id: str, maker):
    created = await client.post(
        "/v1/shipments", json=shipment_payload(customer_id, driver_name="Pat")
    )
    sid = created.json()["id"]
    # Simulate label purchase assigning a tracking number.
    async with maker() as session:
        await session.execute(update(Shipment).values(tracking_number="TRK123"))
        await session.commit()

    ack = await client.post(
        "/v1/tracking/webhooks/swiftline", json={"tracking_number": "TRK123", "code": "PU"}
    )
    assert ack.status_code == 202 and ack.json()["applied"] is True
    dup = await client.post(
        "/v1/tracking/webhooks/swiftline", json={"tracking_number": "TRK123", "code": "PU"}
    )
    assert dup.json()["applied"] is False
    status = (await client.get(f"/v1/shipments/{sid}")).json()["status"]
    assert status == "picked_up"
