"""Vehicle specs, service records, fuel log, metrics, list filters, report and driver reassign."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace

from httpx import AsyncClient

from app.core.db import utcnow
from app.core.email import get_dev_mailbox
from app.modules.fleet import maintenance
from app.modules.shipments.models import ShipmentStatus

TODAY = utcnow().date()  # the API works in UTC days


def day(offset: int) -> str:
    return (TODAY + timedelta(days=offset)).isoformat()


async def make_vehicle(client: AsyncClient, **kw) -> dict:
    body = {"code": "V-500", "kind": "Day cab", "odometer_mi": 100_000} | kw
    resp = await client.post("/v1/vehicles", json=body)
    assert resp.status_code == 201, resp.text
    return resp.json()


async def make_driver(client: AsyncClient, **kw) -> dict:
    resp = await client.post("/v1/drivers", json={"name": "Ana Ruiz"} | kw)
    assert resp.status_code == 201, resp.text
    return resp.json()


async def test_specs_round_trip_and_expiry_alerts(client: AsyncClient):
    v = await make_vehicle(
        client,
        engine="Cummins X15",
        fuel_type="renewable_diesel",
        plate_state="CA",
        registration_expires_on=day(-1),
        insurance_policy="PRG-1182",
        insurance_expires_on=day(10),
        inspection_due_on=day(5),
        ownership="leased",
        axles=3,
        gvwr_lb=80_000,
        pm_interval_mi=25_000,
    )
    assert v["engine"] == "Cummins X15" and v["fuel_type"] == "renewable_diesel"
    assert v["ownership"] == "leased" and v["pm_interval_mi"] == 25_000
    assert f"Registration expired {day(-1)}" in v["alerts"]
    assert "Insurance expires in 10 days" in v["alerts"]
    assert "DOT inspection due in 5 days" in v["alerts"]

    patched = await client.patch(
        f"/v1/vehicles/{v['id']}",
        json={"registration_expires_on": day(300), "inspection_due_on": day(-3)},
    )
    alerts = patched.json()["alerts"]
    assert not any(a.startswith("Registration") for a in alerts)
    assert f"DOT inspection overdue since {day(-3)}" in alerts
    assert (
        await client.post("/v1/vehicles", json={"code": "V-9", "fuel_type": "coal"})
    ).status_code == 422


async def test_schedule_and_complete_updates_next_service(client: AsyncClient):
    v = await make_vehicle(client, pm_interval_mi=25_000, next_service_on=day(-1))
    await make_driver(client, email="ana@example.com", vehicle_id=v["id"])
    when = datetime.combine(TODAY + timedelta(days=1), datetime.min.time(), tzinfo=UTC)
    resp = await client.post(
        f"/v1/vehicles/{v['id']}/service",
        json={
            "kind": "pm_a",
            "scheduled_for": (when + timedelta(hours=16)).isoformat(),
            "shop": "Oakland DC",
            "extra_items": ["Brake inspection", " ", "Tire rotation"],
            "notify_driver": True,
            "mark_in_shop": True,
        },
    )
    assert resp.status_code == 201, resp.text
    r = resp.json()
    assert r["title"] == "PM-A service" and r["status"] == "scheduled"
    assert r["extra_items"] == ["Brake inspection", "Tire rotation"]
    assert r["notified_driver"] == "ana@example.com" and r["marked_in_shop"]
    mail = get_dev_mailbox().messages[-1]
    assert mail.to == "ana@example.com" and "V-500" in mail.subject
    detail = (await client.get(f"/v1/vehicles/{v['id']}")).json()
    assert detail["status"] == "in_shop" and detail["next_scheduled_service"] is not None

    done = await client.post(
        f"/v1/vehicles/{v['id']}/service/{r['id']}/complete",
        json={"odometer_mi": 101_500, "cost": "640.00"},
    )
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "done" and done.json()["cost"] == 640.0
    detail = (await client.get(f"/v1/vehicles/{v['id']}")).json()
    assert detail["odometer_mi"] == 101_500
    assert detail["next_service_mi"] == 126_500  # reading + PM interval
    assert detail["next_service_on"] is None  # the overdue date was this visit
    assert detail["status"] == "in_service"
    assert detail["lifetime_service_cost"] == 640.0
    assert detail["service_records"][0]["id"] == r["id"]
    again = await client.post(f"/v1/vehicles/{v['id']}/service/{r['id']}/complete", json={})
    assert again.status_code == 400

    # A lower reading never winds the odometer back; a repair doesn't touch the PM mileage.
    rep = (
        await client.post(
            f"/v1/vehicles/{v['id']}/service",
            json={"kind": "repair", "title": "Replace mirror", "scheduled_for": when.isoformat()},
        )
    ).json()
    await client.post(
        f"/v1/vehicles/{v['id']}/service/{rep['id']}/complete", json={"odometer_mi": 90_000}
    )
    detail = (await client.get(f"/v1/vehicles/{v['id']}")).json()
    assert detail["odometer_mi"] == 101_500 and detail["next_service_mi"] == 126_500

    # Update, cancel and delete a booking.
    nxt = (
        await client.post(
            f"/v1/vehicles/{v['id']}/service",
            json={"kind": "brakes", "scheduled_for": when.isoformat(), "mark_in_shop": True},
        )
    ).json()
    upd = await client.patch(
        f"/v1/vehicles/{v['id']}/service/{nxt['id']}", json={"shop": "Stockton DC"}
    )
    assert upd.json()["shop"] == "Stockton DC"
    cancelled = await client.post(f"/v1/vehicles/{v['id']}/service/{nxt['id']}/cancel")
    assert cancelled.json()["status"] == "cancelled"
    assert (await client.get(f"/v1/vehicles/{v['id']}")).json()["status"] == "in_service"
    gone = await client.delete(f"/v1/vehicles/{v['id']}/service/{nxt['id']}")
    assert gone.status_code == 204
    listed = (await client.get(f"/v1/vehicles/{v['id']}/service")).json()
    assert [x["id"] for x in listed if x["id"] == nxt["id"]] == []

    schedule = (await client.get("/v1/vehicle-service")).json()
    assert schedule["scheduled"] == []


async def test_mpg_and_cost_per_mile(client: AsyncClient):
    v = await make_vehicle(client)
    fills = [
        (-40, 99_000, "100", "420.00"),  # outside the 30 days
        (-20, 100_000, "100", "400.00"),  # first fill in the window: its fuel isn't counted
        (-10, 100_650, "100", "410.00"),
        (-2, 101_300, "100", "390.00"),
    ]
    for offset, odo, gal, cost in fills:
        resp = await client.post(
            f"/v1/vehicles/{v['id']}/fuel",
            json={"filled_on": day(offset), "odometer_mi": odo, "gallons": gal, "cost": cost},
        )
        assert resp.status_code == 201, resp.text
    when = datetime.combine(TODAY, datetime.min.time(), tzinfo=UTC).isoformat()
    r = (
        await client.post(
            f"/v1/vehicles/{v['id']}/service", json={"kind": "tires", "scheduled_for": when}
        )
    ).json()
    await client.post(
        f"/v1/vehicles/{v['id']}/service/{r['id']}/complete",
        json={"odometer_mi": 101_500, "cost": "500"},
    )
    d = (await client.get(f"/v1/vehicles/{v['id']}")).json()
    assert d["mpg_30d"] == 6.5  # 1,300 mi / 200 gal
    assert d["cost_per_mile_30d"] == round(1300 / 1500, 3)  # (410 + 390 + 500) / 1,500 mi
    assert d["fuel_fills_30d"] == 3 and len(d["fuel_logs"]) == 4
    assert d["odometer_mi"] == 101_500

    page = (await client.get("/v1/vehicles")).json()
    assert page["kpis"]["mpg_30d"] == 6.5

    # Deleting fills: one reading left is not enough data.
    for f in d["fuel_logs"][:2]:
        resp = await client.delete(f"/v1/vehicles/{v['id']}/fuel/{f['id']}")
        assert resp.status_code == 204
    d = (await client.get(f"/v1/vehicles/{v['id']}")).json()
    assert d["mpg_30d"] is None


def test_metric_maths_edge_cases():
    fill = lambda odo, gal, cost=None: SimpleNamespace(  # noqa: E731
        odometer_mi=odo, gallons=Decimal(gal), cost=cost, filled_on=TODAY
    )
    assert maintenance.mpg([]) == (None, 0, Decimal(0))
    assert maintenance.mpg([fill(1000, "50")])[0] is None
    assert maintenance.mpg([fill(1000, "50"), fill(None, "40")])[0] is None
    assert maintenance.mpg([fill(1000, "50"), fill(1600, "100")])[0] == 6.0
    assert maintenance.cost_per_mile([fill(1000, "50", Decimal(200))], []) is None
    svc = SimpleNamespace(odometer_mi=1500, cost=Decimal(150))
    # One fill plus a service reading: 500 mi, the first fill's cost excluded.
    assert maintenance.cost_per_mile([fill(1000, "50", Decimal(200))], [svc]) == 0.3


def test_utilization_days():
    since, today = TODAY - timedelta(days=29), TODAY

    def at(offset: int) -> datetime:
        start = datetime.combine(TODAY + timedelta(days=offset), datetime.min.time(), tzinfo=UTC)
        return start + timedelta(hours=9)

    shipments = [
        SimpleNamespace(  # two days, delivered
            status=ShipmentStatus.DELIVERED,
            pickup_window_start=at(-5),
            delivery_window_end=at(-4),
            eta=None,
        ),
        SimpleNamespace(  # same day again: no double count
            status=ShipmentStatus.DELIVERED,
            pickup_window_start=at(-5),
            delivery_window_end=at(-5),
            eta=None,
        ),
        SimpleNamespace(  # started 40 days ago: only the in-window part counts
            status=ShipmentStatus.DELIVERED,
            pickup_window_start=at(-40),
            delivery_window_end=at(-29),
            eta=None,
        ),
        SimpleNamespace(  # in transit since yesterday: yesterday and today
            status=ShipmentStatus.IN_TRANSIT,
            pickup_window_start=at(-1),
            delivery_window_end=at(-1),
            eta=None,
        ),
    ]
    days = maintenance.used_days(shipments, since, today)
    assert len(days) == 2 + 1 + 2


async def test_list_filters_counts_and_attention_sort(client: AsyncClient):
    a = await make_vehicle(client, code="V-300", kind="Day cab", fuel_pct=15)
    b = await make_vehicle(client, code="V-200", kind="Reefer 53'", next_service_on=day(3))
    c = await make_vehicle(client, code="V-100", kind="Day cab", status="in_shop")
    d = await make_vehicle(client, code="V-050", kind="Day cab", fuel_pct=80)
    page = (await client.get("/v1/vehicles")).json()
    counts = page["counts"]
    assert counts["all"] == 4 and counts["low_fuel"] == 1 and counts["service_due_7d"] == 1
    assert counts["kinds"] == {"Day cab": 3, "Reefer 53'": 1}
    assert page["kpis"]["in_shop"] == 1 and page["kpis"]["mpg_30d"] is None
    assert page["kpis"]["avg_shop_days"] is None
    # Attention first: alerts (by code), then in the shop, then the rest.
    assert [i["code"] for i in page["items"]] == ["V-200", "V-300", "V-100", "V-050"]

    async def codes(**params) -> list[str]:
        return [
            i["code"] for i in (await client.get("/v1/vehicles", params=params)).json()["items"]
        ]

    assert await codes(low_fuel="true") == [a["code"]]
    assert await codes(service_due="true") == [b["code"]]
    assert await codes(status="in_shop") == [c["code"]]
    assert await codes(kind="Day cab") == ["V-300", "V-100", d["code"]]

    # A booking within a week also counts as service due.
    when = datetime.combine(TODAY + timedelta(days=5), datetime.min.time(), tzinfo=UTC)
    await client.post(
        f"/v1/vehicles/{d['id']}/service",
        json={"kind": "pm_b", "scheduled_for": when.isoformat()},
    )
    assert set(await codes(service_due="true")) == {"V-200", "V-050"}
    schedule = (await client.get("/v1/vehicle-service")).json()
    assert [s["vehicle"]["code"] for s in schedule["scheduled"]] == ["V-050"]
    assert {x["code"] for x in schedule["due"]} == {"V-200"}


async def test_report_csv(client: AsyncClient):
    v = await make_vehicle(client, engine="Detroit DD15", plate="8ABC123")
    await client.post(
        f"/v1/vehicles/{v['id']}/fuel",
        json={"filled_on": day(-1), "gallons": "88.5", "odometer_mi": 100_400, "location": "Tracy"},
    )
    await client.post(
        f"/v1/vehicles/{v['id']}/service",
        json={"kind": "dot_inspection", "scheduled_for": datetime.now(UTC).isoformat()},
    )
    resp = await client.get(f"/v1/vehicles/{v['id']}/report.csv")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/csv")
    assert 'filename="V-500-report.csv"' in resp.headers["content-disposition"]
    text = resp.text
    for part in ("Detroit DD15", "8ABC123", "Service history", "Annual DOT inspection", "Fuel log"):
        assert part in text
    assert "88.50" in text and "Tracy" in text


async def test_reassign_driver(client: AsyncClient):
    v = await make_vehicle(client)
    other = await make_vehicle(client, code="V-501")
    d1 = await make_driver(client, name="Ana Ruiz", vehicle_id=v["id"])
    d2 = await make_driver(client, name="Bo Li", vehicle_id=other["id"])
    resp = await client.put(f"/v1/vehicles/{v['id']}/driver", json={"driver_id": d2["id"]})
    assert resp.status_code == 200, resp.text
    assert resp.json()["driver"]["name"] == "Bo Li"
    assert (await client.get(f"/v1/drivers/{d1['id']}")).json()["vehicle"] is None
    assert (await client.get(f"/v1/drivers/{d2['id']}")).json()["vehicle"]["id"] == v["id"]
    assert (await client.get(f"/v1/vehicles/{v['id']}")).json()["driver"]["id"] == d2["id"]

    cleared = await client.put(f"/v1/vehicles/{v['id']}/driver", json={"driver_id": None})
    assert cleared.json()["driver"] is None
    assert (await client.get(f"/v1/vehicles/{v['id']}")).json()["driver"] is None
