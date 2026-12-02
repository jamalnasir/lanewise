"""Delivery feedback: rated on the public tracking page, read back as NPS and driver ratings."""

import uuid

from httpx import AsyncClient

from app.modules.feedback.api import score
from app.modules.feedback.models import DeliveryFeedback
from tests.conftest import shipment_payload


def test_nps_counts_promoters_minus_detractors():
    rows = [
        DeliveryFeedback(rating=5, nps=10),
        DeliveryFeedback(rating=5, nps=9),
        DeliveryFeedback(rating=4, nps=8),
        DeliveryFeedback(rating=2, nps=3),
        DeliveryFeedback(rating=4, nps=None),
    ]
    s = score(rows)
    assert s.responses == 5 and s.nps_responses == 4
    assert s.nps == 25  # (2 promoters - 1 detractor) / 4
    assert s.avg_rating == 4.0
    assert score([]).nps is None


async def _delivered(client: AsyncClient, customer_id: str, driver_id: str | None = None) -> dict:
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    if driver_id:
        await client.put(f"/v1/shipments/{s['id']}/assignment", json={"driver_id": driver_id})
    for st in ("assigned", "picked_up", "in_transit", "delivered"):
        await client.post(f"/v1/shipments/{s['id']}/transitions", json={"status": st})
    return (await client.get(f"/v1/shipments/{s['id']}")).json()


async def test_rate_a_delivery_from_its_tracking_link(client: AsyncClient, customer_id: str):
    driver = (
        await client.post("/v1/drivers", json={"name": "Rae Rated", "skip_onboarding": True})
    ).json()
    s = await _delivered(client, customer_id, driver["id"])
    token = s["share_url"].rsplit("/", 1)[-1]

    page = (await client.get(f"/v1/public/track/{token}")).json()
    assert page["can_rate"] is True and page["feedback"] is None

    sent = await client.post(
        f"/v1/public/track/{token}/feedback", json={"rating": 5, "nps": 10, "comment": "On time"}
    )
    assert sent.status_code == 200, sent.text
    again = await client.post(f"/v1/public/track/{token}/feedback", json={"rating": 4, "nps": 6})
    assert again.json()["rating"] == 4  # answering again replaces the answer
    page = (await client.get(f"/v1/public/track/{token}")).json()
    assert page["feedback"]["rating"] == 4 and page["feedback"]["nps"] == 6

    summary = (await client.get("/v1/feedback/summary")).json()
    assert summary["overall"]["responses"] == 1 and summary["overall"]["nps"] == -100
    assert summary["recent"][0]["shipment_number"] == s["number"]
    customer = (await client.get(f"/v1/customers/{customer_id}")).json()
    assert customer["stats"]["nps"] == -100 and customer["stats"]["avg_rating"] == 4.0
    assert s["driver_id"] == driver["id"]
    d = (await client.get(f"/v1/drivers/{driver['id']}")).json()
    assert d["rating"] == 4.0 and d["ratings"] == 1


async def test_feedback_only_after_delivery(client: AsyncClient, customer_id: str):
    s = (await client.post("/v1/shipments", json=shipment_payload(customer_id))).json()
    token = (await client.get(f"/v1/shipments/{s['id']}")).json()["share_url"].rsplit("/", 1)[-1]
    assert (await client.get(f"/v1/public/track/{token}")).json()["can_rate"] is False
    early = await client.post(f"/v1/public/track/{token}/feedback", json={"rating": 5})
    assert early.status_code == 400
    bad = await client.post("/v1/public/track/not-a-token/feedback", json={"rating": 5})
    assert bad.status_code == 404
    wrong = await client.post(f"/v1/public/track/{token}/feedback", json={"rating": 9})
    assert wrong.status_code == 422
    assert uuid.UUID(s["id"])
