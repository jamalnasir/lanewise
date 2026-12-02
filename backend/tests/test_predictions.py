"""Delivery-time models, quote scoring and address checks, trained on a history built here with
real patterns in it: three lanes of different lengths with the same 3-hour delivery window, and
a slow carrier. The models must find those patterns and beat their baselines."""

import random
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from httpx import AsyncClient

from app.core.db import open_tenant_session, tenant_db_name
from app.modules.predictions import scoring
from app.modules.shipments.models import RiskLevel, Shipment, ShipmentEvent, ShipmentStatus

LANES = {  # destination: (city, region, zip, miles, typical transit hours)
    "SJ": ("San Jose", "CA", "95113", 45, 1.4),
    "SAC": ("Sacramento", "CA", "95814", 85, 2.3),
    "FRE": ("Fresno", "CA", "93721", 180, 3.6),
}
START = datetime(2026, 9, 1, 8, tzinfo=UTC)


async def _tenant(client: AsyncClient) -> uuid.UUID:
    return uuid.UUID((await client.get("/v1/auth/me")).json()["organization"]["id"])


def _shipment(t, customer, n, lane, carrier, start, *, status, line1="1 Main St") -> Shipment:
    city, region, zip_, miles, _ = LANES[lane]
    return Shipment(
        tenant_id=t,
        number=f"SL-{n}",
        customer_id=customer,
        origin_name="Oakland DC",
        origin_city="Oakland",
        origin_region="CA",
        destination_name="Store",
        destination_line1=line1,
        destination_city=city,
        destination_region=region,
        destination_postal_code=zip_,
        distance_mi=miles,
        pickup_window_start=start,
        pickup_window_end=start + timedelta(hours=1),
        delivery_window_start=start + timedelta(hours=1),
        delivery_window_end=start + timedelta(hours=3),
        weight_lb=500,
        pallets=2,
        carrier=carrier,
        service="ground",
        status=status,
    )


async def build_history(client: AsyncClient, customer_id: str, n: int = 240) -> uuid.UUID:
    t = await _tenant(client)
    rnd = random.Random(7)
    async with open_tenant_session(tenant_db_name(t)) as session:
        for i in range(n):
            lane = rnd.choice(list(LANES))
            carrier = rnd.choice(["fastco", "slowco"])
            start = START + timedelta(hours=7 * i)
            s = _shipment(
                t,
                uuid.UUID(customer_id),
                1000 + i,
                lane,
                carrier,
                start,
                status=ShipmentStatus.DELIVERED,
            )
            session.add(s)
            await session.flush()
            hours = LANES[lane][4] * (1.45 if carrier == "slowco" else 1.0) + rnd.gauss(0, 0.25)
            session.add(
                ShipmentEvent(
                    tenant_id=t,
                    shipment_id=s.id,
                    status=ShipmentStatus.DELIVERED,
                    occurred_at=start + timedelta(hours=max(0.3, hours)),
                )
            )
        await session.commit()
    return t


async def test_needs_enough_history(client: AsyncClient):
    r = await client.post("/v1/predictions/train")
    assert r.status_code == 200
    assert r.json()["trained"] == [] and "Needs 100 delivered shipments" in r.json()["note"]
    models = (await client.get("/v1/predictions/models")).json()
    assert models["history"] == 0 and models["min_history"] == 100 and models["models"] == []


async def test_models_learn_lanes_and_carriers_and_set_risk(client: AsyncClient, customer_id: str):
    t = await build_history(client, customer_id)
    r = (await client.post("/v1/predictions/train")).json()
    by_kind = {m["kind"]: m for m in r["trained"]}
    transit, late = by_kind["transit"], by_kind["late"]
    assert transit["active"] and late["active"], r
    assert transit["samples"] == 240 and transit["tested_on"] == 48
    assert transit["metrics"]["mae_hours"] < transit["baseline"]["mae_hours"]
    assert late["metrics"]["brier"] < late["baseline"]["brier"] and late["metrics"]["auc"] > 0.8

    # Shipments on their way get predictions; a reported problem keeps its high risk.
    later = START + timedelta(days=80)
    async with open_tenant_session(tenant_db_name(t)) as session:
        near = _shipment(
            t, uuid.UUID(customer_id), 1, "SJ", "fastco", later, status=ShipmentStatus.BOOKED
        )
        far = _shipment(
            t, uuid.UUID(customer_id), 2, "FRE", "slowco", later, status=ShipmentStatus.IN_TRANSIT
        )
        flagged = _shipment(
            t, uuid.UUID(customer_id), 3, "SJ", "fastco", later, status=ShipmentStatus.IN_TRANSIT
        )
        flagged.risk_level, flagged.risk_source = RiskLevel.HIGH, "exception"
        session.add_all([near, far, flagged])
        await session.commit()
        assert await scoring.score_shipments(session, t) == 3
        await session.refresh(near)
        await session.refresh(far)
        await session.refresh(flagged)
        assert near.late_probability < Decimal("0.2") and near.risk_level == RiskLevel.LOW
        assert far.late_probability > Decimal("0.7") and far.risk_level == RiskLevel.HIGH
        assert near.risk_source == far.risk_source == "model"
        hours = (far.predicted_delivery_at - later).total_seconds() / 3600
        assert 4.5 < hours < 6.0  # Fresno with the slow carrier: about 3.6 x 1.45 hours
        assert (flagged.risk_level, flagged.risk_source) == (RiskLevel.HIGH, "exception")

    shipped = (await client.get(f"/v1/shipments/{far.id}")).json()
    assert (
        shipped["late_probability"]
        and shipped["predicted_delivery_at"]
        and shipped["risk_source"] == "model"
    )


async def test_quotes_get_on_time_chances_and_expected_cost(client: AsyncClient, customer_id: str):
    t = await build_history(client, customer_id)
    await client.post("/v1/predictions/train")
    async with open_tenant_session(tenant_db_name(t)) as session:
        s = _shipment(
            t,
            uuid.UUID(customer_id),
            9,
            "SAC",
            "",
            START + timedelta(days=90),
            status=ShipmentStatus.DRAFT,
        )
        quotes = [
            ("fastco", "ground", Decimal("120")),
            ("slowco", "ground", Decimal("95")),
            ("ups", "ground", Decimal("80")),
        ]
        fast, slow, unknown = await scoring.score_quotes(session, t, s, quotes)
        assert fast.on_time_probability > 0.7 > slow.on_time_probability
        assert unknown.on_time_probability is None  # never seen: no guess
        assert fast.expected_cost is None  # no late-delivery cost set yet

    settings = await client.put("/v1/predictions/settings", json={"late_cost": "150"})
    assert settings.json()["late_cost"] == "150.00"
    async with open_tenant_session(tenant_db_name(t)) as session:
        fast, slow, _ = await scoring.score_quotes(session, t, s, quotes)
        # The cheaper slow carrier costs more once its lateness is priced in.
        assert fast.expected_cost < slow.expected_cost
        assert fast.expected_cost == (
            Decimal("120") + Decimal("150") * Decimal(str(1 - fast.on_time_probability))
        ).quantize(Decimal("0.01"))


async def test_training_needs_an_admin_and_keeps_ten_versions(
    client: AsyncClient, customer_id: str, anon: AsyncClient
):
    key = (await client.post("/v1/api-keys", json={"name": "k", "access": "write"})).json()[
        "secret"
    ]
    anon.headers["Authorization"] = f"Bearer {key}"
    assert (await anon.post("/v1/predictions/train")).status_code == 403
    await build_history(client, customer_id, n=120)
    for _ in range(12):
        await client.post("/v1/predictions/train")
    models = (await client.get("/v1/predictions/models")).json()["models"]
    versions = sorted(m["version"] for m in models if m["kind"] == "transit")
    assert versions[-1] == 12 and len(versions) == 10


# ---------------------------------------------------------------- address checks


async def _deliveries(
    client: AsyncClient, customer_id: str, rows: list[tuple[str, str, str, str, ShipmentStatus]]
) -> None:
    t = await _tenant(client)
    async with open_tenant_session(tenant_db_name(t)) as session:
        for i, (line1, city, region, zip_, status) in enumerate(rows):
            s = _shipment(
                t,
                uuid.UUID(customer_id),
                5000 + i,
                "SAC",
                "fastco",
                START + timedelta(days=i),
                status=status,
                line1=line1,
            )
            s.destination_city, s.destination_region, s.destination_postal_code = city, region, zip_
            session.add(s)
        await session.commit()


async def test_address_checks_use_the_delivery_history(client: AsyncClient, customer_id: str):
    D, X = ShipmentStatus.DELIVERED, ShipmentStatus.FAILED
    await _deliveries(
        client,
        customer_id,
        [
            ("500 J St Apt 4", "Sacramento", "CA", "95814", D),
            ("500 J Street, Apt 7", "Sacramento", "CA", "95814", D),
            ("1450 Maritime St", "Oakland", "CA", "94607", D),
            ("1450 Maritime St", "Oakland", "CA", "94607", D),
            ("1450 Maritime St", "Oakland", "CA", "94607", D),
            ("9 Elm St", "Davis", "CA", "95616", X),
            ("9 Elm St", "Davis", "CA", "95616", X),
        ],
    )

    def check(**a):
        return client.post("/v1/predictions/address-check", json={"region": "CA", **a})

    unit = (await check(line1="500 J St", city="Sacramento", postal_code="95814")).json()
    assert [f["code"] for f in unit["findings"]] == ["missing_unit"] and unit["risk"] == "medium"
    assert unit["delivered_here"] == 2

    wrong_city = (await check(line1="500 J St Apt 4", city="Davis", postal_code="95814")).json()
    assert wrong_city["findings"][0]["code"] == "zip_city"
    assert wrong_city["findings"][0]["suggestion"] == {"city": "Sacramento", "region": "CA"}

    typo = (await check(line1="1450 Maritim St", city="Oakland", postal_code="94607")).json()
    assert typo["findings"][0]["code"] == "near_match"
    assert typo["findings"][0]["suggestion"] == {"line1": "1450 Maritime St"}

    failed = (await check(line1="9 Elm Street", city="Davis", postal_code="95616")).json()
    assert failed["risk"] == "high" and failed["failed_here"] == 2

    fine = (await check(line1="1450 Maritime St", city="Oakland", postal_code="94607")).json()
    assert fine == {"risk": "low", "findings": [], "delivered_here": 3, "failed_here": 0}

    zipless = (await check(line1="77 New Rd", city="Oakland", postal_code="")).json()
    assert zipless["findings"][0] == {
        "code": "missing_zip",
        "severity": "warn",
        "message": "No ZIP. Deliveries to Oakland used 94607 (3 times).",
        "suggestion": {"postal_code": "94607"},
    }
