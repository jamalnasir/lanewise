"""Seed a demo company: python -m app.scripts.seed

Creates the company in the control database, provisions its own database, fills it with
customers and shipments, and adds demo sign-in accounts. Idempotent: re-running replaces
only the demo company's data.

Local demo sign-in (development only, never use outside a local machine): one account per
role, listed in app/modules/identity/demo.py with their shared password. The sign-in page shows
a button for each.

Add missing demo accounts to an existing demo company, keeping all its data:
  python -m app.scripts.seed --accounts
"""

import asyncio
import random
import sys
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

import app.models  # noqa: F401
from app.core.db import (
    control_sessionmaker,
    open_tenant_session,
    reset_engines,
    tenant_db_name,
    utcnow,
)
from app.core.security import hash_password
from app.modules.crm.models import Contact, Customer, CustomerStatus, CustomerTier
from app.modules.fleet.backfill import backfill_fleet
from app.modules.fleet.models import Driver, Vehicle
from app.modules.identity.demo import DEMO_ACCOUNTS, DEMO_COMPANY, DEMO_PASSWORD, DEMO_TENANT_ID
from app.modules.identity.models import (
    AuthSession,
    Invitation,
    Membership,
    Organization,
    PasswordResetToken,
    RecoveryCode,
    TenantDatabase,
    User,
)
from app.modules.identity.provisioning import create_tenant_database, registry_row
from app.modules.routeplans.models import PlanStatus, RoutePlan, RouteStop
from app.modules.shipments.models import RiskLevel, Shipment, ShipmentEvent, ShipmentStatus
from app.modules.tracking.api import register_tracking_number
from app.modules.tracking.models import TrackingIndex
from app.modules.workspace.models import CompanyProfile, Location
from app.modules.workspace.service import get_profile

# One account per role; the password is DEMO_PASSWORD in app/modules/identity/demo.py.
DEMO_USERS = DEMO_ACCOUNTS

CUSTOMERS = [
    # name, tier, status, locations, health, owner, preference, contact, title
    (
        "Harborline Retail",
        CustomerTier.ENTERPRISE,
        CustomerStatus.ACTIVE,
        "6 locations",
        86,
        "Nadia Rahman",
        "Email before 2 PM",
        "Laura Bennett",
        "VP Supply Chain",
    ),
    (
        "Northgate Supply",
        CustomerTier.ENTERPRISE,
        CustomerStatus.ACTIVE,
        "4 DCs",
        91,
        "Omar Siddiqui",
        "Phone",
        "Kevin Walsh",
        "Director of Logistics",
    ),
    (
        "Vantage Commerce",
        CustomerTier.MID_MARKET,
        CustomerStatus.ACTIVE,
        "3 sites",
        88,
        "Nadia Rahman",
        "Portal",
        "Priya Desai",
        "Operations Manager",
    ),
    (
        "Cedar Home Goods",
        CustomerTier.MID_MARKET,
        CustomerStatus.AT_RISK,
        "9 stores",
        61,
        "Omar Siddiqui",
        "SMS",
        "Tom Becker",
        "Receiving Lead",
    ),
    (
        "Bluewater Distribution",
        CustomerTier.MID_MARKET,
        CustomerStatus.GROWING,
        "2 DCs",
        82,
        "Hana Kim",
        "Email",
        "Grace Okafor",
        "Logistics Coordinator",
    ),
    (
        "Meridian Health Supply",
        CustomerTier.ENTERPRISE,
        CustomerStatus.ACTIVE,
        "11 clinics",
        94,
        "Hana Kim",
        "Email",
        "Elena Ruiz",
        "Supply Chain Director",
    ),
    (
        "Summit Fresh Foods",
        CustomerTier.MID_MARKET,
        CustomerStatus.AT_RISK,
        "Cold chain",
        64,
        "Nadia Rahman",
        "Phone",
        "Chris Morgan",
        "Food Safety Manager",
    ),
    (
        "Golden Valley Grocers",
        CustomerTier.SMB,
        CustomerStatus.ONBOARDING,
        "14 stores",
        75,
        "Omar Siddiqui",
        "Email",
        "Ryan Patel",
        "VP Operations",
    ),
]

# Illustrative street addresses for the demo cities: (pickup street, postal code, delivery street).
STREETS = {
    "Oakland": ("1450 Maritime St", "94607", "300 Frank H Ogawa Plz"),
    "Sacramento": ("3801 Industrial Blvd", "95814", "500 J St"),
    "Tracy": ("2900 W Grant Line Rd", "95304", "1100 N Tracy Blvd"),
    "Pleasanton": ("5750 Owens Dr", "94588", "1 Stoneridge Mall Rd"),
    "Fremont": ("44700 Industrial Dr", "94538", "39100 Argonaut Way"),
    "Stockton": ("2120 Navy Dr", "95206", "5130 Pacific Ave"),
    "Napa": ("100 Cushing Way", "94558", "1300 1st St"),
    "Benicia": ("4500 Park Rd", "94510", "715 1st St"),
    "San Francisco": ("2000 Cesar Chavez", "94124", "865 Market St"),
    "Antioch": ("2600 W 10th St", "94509", "2550 Somersville Rd"),
    "Walnut Creek": ("1500 Mt Diablo Blvd", "94596", "1975 Diamond Blvd"),
    "Davis": ("2121 2nd St", "95618", "500 1st St"),
    "San Jose": ("1880 Lundy Ave", "95112", "925 Blossom Hill Rd"),
}

LANES = [
    ("Oakland DC", "Oakland", "Sacramento", "I-80 E", 81),
    ("Tracy Yard", "Tracy", "Pleasanton", "I-580 W", 24),
    ("Oakland DC", "Oakland", "Fremont", "I-880 S", 26),
    ("Stockton DC", "Stockton", "Sacramento", "I-5 N", 48),
    ("Napa Hub", "Napa", "Benicia", "SR-29 S", 24),
    ("SF Crossdock", "San Francisco", "Oakland", "Bay Bridge", 12),
    ("Antioch Yard", "Antioch", "Walnut Creek", "SR-4 W", 21),
    ("Stockton DC", "Stockton", "Fremont", "I-580 W", 62),
    ("Sacramento DC", "Sacramento", "Davis", "I-80 W", 15),
    ("Oakland DC", "Oakland", "San Jose", "I-880 S", 41),
]

DRIVERS = [
    ("Marcus Reid", "V-204 · Sleeper tractor"),
    ("Elena Vasquez", "V-118 · Box 26'"),
    ("Daniel Brooks", "V-162 · Sleeper"),
    ("Andre Coleman", "V-231 · Day cab"),
    ("Tyler Nguyen", "V-090 · Box 24'"),
    ("Jasmine Park", "V-145 · Sprinter"),
    ("Robert Chen", "V-077 · Reefer 53'"),
    ("Luis Herrera", "V-212 · Day cab"),
    ("Darnell Hayes", "V-221 · Box 26'"),
    ("Michael Ortiz", "V-184 · Day cab"),
]

COMMODITIES = [
    "Consumer electronics",
    "Home goods",
    "Packaged food",
    "Medical supplies",
    "Apparel",
    "Beverages",
]
EQUIPMENT = ["Dry van 53'", "Box truck 26'", "Reefer 53'", "Sprinter"]


def _shipment(
    rng: random.Random,
    n: int,
    customer: Customer,
    now: datetime,
    status: ShipmentStatus,
    risk: RiskLevel,
    delay: int,
    note: str = "",
) -> Shipment:
    origin_name, origin, dest, route, miles = rng.choice(LANES)
    driver, vehicle = rng.choice(DRIVERS)
    pickup_start = now - timedelta(hours=rng.randint(1, 5))
    delivery_start = now + timedelta(minutes=rng.randint(-60, 240))
    delivery_end = delivery_start + timedelta(minutes=rng.choice([30, 60, 120]))
    eta = delivery_start + timedelta(minutes=rng.randint(0, 25) + delay)
    pallets = rng.randint(2, 24)
    s = Shipment(
        tenant_id=DEMO_TENANT_ID,
        number=f"SL-{48000 + n * 37 % 2000}",
        customer_id=customer.id,
        customer_reference=f"PO-{rng.randint(10000, 99999)}",
        origin_name=origin_name,
        origin_line1=STREETS[origin][0],
        origin_city=origin,
        origin_region="CA",
        origin_postal_code=STREETS[origin][1],
        origin_phone="(510) 555-0100",
        destination_name=f"{customer.name.split()[0]} · {dest}",
        destination_contact=customer.contacts[0].name if customer.contacts else "",
        destination_line1=STREETS[dest][2],
        destination_city=dest,
        destination_region="CA",
        destination_postal_code=STREETS[dest][1],
        destination_phone="(916) 555-0142",
        route_label=route,
        distance_mi=miles,
        pickup_window_start=pickup_start,
        pickup_window_end=pickup_start + timedelta(hours=2),
        delivery_window_start=delivery_start,
        delivery_window_end=delivery_end,
        eta=eta if status != ShipmentStatus.DELIVERED else delivery_start,
        pallets=pallets,
        weight_lb=pallets * rng.randint(400, 700),
        length_in=Decimal(48),
        width_in=Decimal(40),
        height_in=Decimal(rng.choice([36, 48, 60])),
        commodity=rng.choice(COMMODITIES),
        equipment=rng.choice(EQUIPMENT),
        driver_name=driver if status != ShipmentStatus.BOOKED else "",
        vehicle_label=vehicle if status != ShipmentStatus.BOOKED else "",
        carrier="pacific",
        service="Dedicated Truck",
        tracking_number=f"PAC{rng.randint(10**11, 10**12 - 1)}",
        status=status,
        risk_level=risk,
        delay_minutes=delay,
        status_note=note,
    )
    s.events = [
        ShipmentEvent(
            tenant_id=DEMO_TENANT_ID,
            status=ShipmentStatus.BOOKED,
            description="Shipment booked",
            occurred_at=pickup_start - timedelta(days=1),
        ),
        ShipmentEvent(
            tenant_id=DEMO_TENANT_ID,
            status=status,
            description=f"Status: {status}",
            location=origin,
            occurred_at=now - timedelta(minutes=rng.randint(5, 90)),
        ),
    ]
    return s


# Demo fleet details: phone, home base, licence class, and for vehicles make/model/year.
DRIVER_DETAILS = {
    "Marcus Reid": ("(510) 555-0148", "Oakland DC", "CDL-A"),
    "Elena Vasquez": ("(510) 555-0193", "Oakland DC", "CDL-B"),
    "Daniel Brooks": ("(209) 555-0117", "Stockton DC", "CDL-A"),
    "Andre Coleman": ("(209) 555-0162", "Stockton DC", "CDL-A"),
    "Tyler Nguyen": ("(916) 555-0124", "Sacramento DC", "CDL-B"),
    "Jasmine Park": ("(510) 555-0171", "Oakland DC", "Class C"),
    "Robert Chen": ("(209) 555-0136", "Stockton DC", "CDL-A"),
    "Luis Herrera": ("(209) 555-0189", "Stockton DC", "CDL-A"),
    "Darnell Hayes": ("(916) 555-0155", "Sacramento DC", "CDL-B"),
    "Michael Ortiz": ("(408) 555-0102", "Oakland DC", "CDL-A"),
}
VEHICLE_DETAILS = {
    "V-204": ("Peterbilt", "389", 2023, 26),
    "V-118": ("Isuzu", "FTR", 2022, 12),
    "V-162": ("Kenworth", "T680", 2021, 26),
    "V-231": ("Freightliner", "Cascadia", 2024, 26),
    "V-090": ("Hino", "L6", 2020, 10),
    "V-145": ("Mercedes-Benz", "Sprinter 3500", 2023, 3),
    "V-077": ("Freightliner", "Cascadia", 2022, 26),
    "V-212": ("Volvo", "VNL 300", 2023, 26),
    "V-221": ("Isuzu", "FTR", 2021, 12),
    "V-184": ("International", "LT", 2022, 26),
}


async def seed_fleet(session: AsyncSession) -> None:
    """Drivers and vehicles from the shipments' names, then demo details on them."""
    await session.run_sync(lambda s: backfill_fleet(s.connection()))
    rng = random.Random(7)
    today = date.today()
    for d in await session.scalars(select(Driver).where(Driver.tenant_id == DEMO_TENANT_ID)):
        phone, base, licence = DRIVER_DETAILS.get(d.name, ("", "", "CDL-A"))
        first, last = d.name.lower().split()[0], d.name.lower().split()[-1]
        d.phone, d.home_base, d.license_class = phone, base, licence
        d.email = f"{first}.{last}@bayline.example.com"
        d.hired_on = date(2018 + rng.randint(0, 6), rng.randint(1, 12), 1)
        d.license_expires_on = today + timedelta(days=rng.choice([20, 180, 400, 700]))
        d.medical_expires_on = today + timedelta(days=rng.choice([12, 90, 300, 500]))
    for v in await session.scalars(select(Vehicle).where(Vehicle.tenant_id == DEMO_TENANT_ID)):
        make, model, year, pallets = VEHICLE_DETAILS.get(v.code, ("", "", None, None))
        v.make, v.model, v.year, v.capacity_pallets = make, model, year, pallets
        letters = "".join(rng.choice("ABCDEFGHJKLMNPRSTUVWXYZ") for _ in range(3))
        v.plate = f"{rng.randint(5, 9)}{letters}{rng.randint(100, 999)}"
        v.home_base = (
            "Stockton DC" if v.code in {"V-162", "V-231", "V-077", "V-212"} else "Oakland DC"
        )
        v.odometer_mi = rng.randint(40_000, 260_000)
        v.fuel_pct = rng.randint(14, 96)
        v.next_service_on = today + timedelta(days=rng.choice([-2, 6, 25, 60, 90]))
        v.next_service_mi = (v.odometer_mi // 15_000 + 1) * 15_000
    await session.commit()
    await seed_route_plans(session)


# Demo route plans: stops listed in the planner's current order (not yet optimized).
ROUTE_PLANS = [
    (
        "East Bay loop",
        1,
        "07:00",
        "Elena Vasquez",
        "V-118",
        [
            ("Harborline", "Emeryville", -122.2852, 37.8313, "07:00", "09:00"),
            ("Vantage", "Berkeley", -122.2727, 37.8715, "07:30", "10:00"),
            ("Bluewater", "Richmond", -122.3477, 37.9358, "09:00", "11:00"),
            ("Cedar", "Hercules", -122.2886, 38.0171, "09:30", "12:00"),
            ("Golden Valley", "Pinole", -122.2989, 38.0044, "09:00", "11:00"),
            ("Northgate", "Vallejo", -122.2566, 38.1041, "10:00", "12:00"),
            ("Summit", "Benicia", -122.1586, 38.0494, "10:30", "12:30"),
            ("Harborline", "Concord", -122.0311, 37.978, "12:00", "14:00"),
            ("Meridian", "Martinez", -122.1341, 38.0194, "11:00", "13:00"),
            ("Vantage", "Walnut Creek", -122.0652, 37.9101, "12:30", "14:30"),
            ("Cedar", "Lafayette", -122.118, 37.8858, "13:00", "15:00"),
        ],
    ),
    (
        "Valley run",
        0,
        "06:30",
        "Luis Herrera",
        "V-212",
        [
            ("Northgate", "Tracy", -121.4252, 37.7397, "07:30", "10:00"),
            ("Summit", "Stockton", -121.2908, 37.9577, "08:00", "11:00"),
            ("Golden Valley", "Sacramento", -121.4944, 38.5816, "11:00", "14:00"),
            ("Meridian", "Davis", -121.7405, 38.5449, "12:00", "15:00"),
            ("Bluewater", "Fairfield", -122.0399, 38.2494, "13:30", "16:00"),
        ],
    ),
]


async def seed_route_plans(session: AsyncSession) -> None:
    customers = {c.name.split()[0]: c.id for c in await session.scalars(select(Customer))}
    drivers = {d.name: d.id for d in await session.scalars(select(Driver))}
    vehicles = {v.code: v.id for v in await session.scalars(select(Vehicle))}
    hhmm = lambda s: time.fromisoformat(s)  # noqa: E731
    for n, (name, day, depart, driver, vehicle, stops) in enumerate(ROUTE_PLANS):
        plan = RoutePlan(
            tenant_id=DEMO_TENANT_ID,
            code=f"R-{1042 + n}",
            name=name,
            plan_date=date.today() + timedelta(days=day),
            depart_time=hhmm(depart),
            depot_name="Oakland DC" if n == 0 else "Stockton DC",
            depot_lat=37.8044 if n == 0 else 37.9577,
            depot_lng=-122.2711 if n == 0 else -121.2908,
            driver_id=drivers.get(driver),
            vehicle_id=vehicles.get(vehicle),
            status=PlanStatus.SCHEDULED,
        )
        plan.stops = [
            RouteStop(
                tenant_id=DEMO_TENANT_ID,
                position=i,
                name=f"{cust} · {city}",
                customer_id=customers.get(cust),
                city=city,
                lng=lng,
                lat=lat,
                window_start=hhmm(ws),
                window_end=hhmm(we),
                service_minutes=20,
            )
            for i, (cust, city, lng, lat, ws, we) in enumerate(stops, start=1)
        ]
        session.add(plan)
    await session.commit()


async def seed_business(session: AsyncSession) -> list[Shipment]:
    """Customers and shipments, written into the demo company's own database."""
    rng = random.Random(42)
    for model in (
        Location,
        CompanyProfile,
        RouteStop,
        RoutePlan,
        ShipmentEvent,
        Shipment,
        Contact,
        Customer,
        Driver,
        Vehicle,
    ):
        await session.execute(delete(model).where(model.tenant_id == DEMO_TENANT_ID))

    customers = []
    for i, (name, tier, status, locs, health, owner, pref, contact, title) in enumerate(CUSTOMERS):
        c = Customer(
            tenant_id=DEMO_TENANT_ID,
            name=name,
            tier=tier,
            status=status,
            locations_summary=locs,
            health_score=health,
            account_owner=owner,
            contact_preference=pref,
            customer_since=date(2021 + i % 4, 1 + i, 1),
        )
        first = contact.split()[0].lower()
        domain = name.split()[0].lower()
        c.contacts = [
            Contact(
                tenant_id=DEMO_TENANT_ID,
                name=contact,
                title=title,
                email=f"{first}@{domain}.example",
                is_primary=True,
            )
        ]
        customers.append(c)
    session.add_all(customers)
    await session.flush()

    now = utcnow().replace(second=0, microsecond=0)
    mix = (
        [(ShipmentStatus.IN_TRANSIT, RiskLevel.LOW, 0)] * 14
        + [(ShipmentStatus.OUT_FOR_DELIVERY, RiskLevel.LOW, 0)] * 4
        + [(ShipmentStatus.PICKED_UP, RiskLevel.LOW, 0)] * 3
        + [(ShipmentStatus.ASSIGNED, RiskLevel.LOW, 0)] * 3
        + [(ShipmentStatus.BOOKED, RiskLevel.LOW, 0)] * 2
        + [(ShipmentStatus.IN_TRANSIT, RiskLevel.MEDIUM, 0)] * 4
        + [(ShipmentStatus.IN_TRANSIT, RiskLevel.HIGH, 22)] * 2
        + [(ShipmentStatus.IN_TRANSIT, RiskLevel.MEDIUM, 47)] * 1
        + [(ShipmentStatus.FAILED, RiskLevel.HIGH, 0)] * 2
        + [(ShipmentStatus.DELIVERED, RiskLevel.LOW, 0)] * 22
        + [(ShipmentStatus.DELIVERED, RiskLevel.LOW, 15)] * 2
    )
    shipments = []
    for n, (status, risk, delay) in enumerate(mix, start=1):
        note = "No receiver on site" if status == ShipmentStatus.FAILED else ""
        shipments.append(_shipment(rng, n, rng.choice(customers), now, status, risk, delay, note))
    # 30 days of completed deliveries (analytics, driver and customer history).
    k = 0
    for days_ago in range(1, 31):
        day = now - timedelta(days=days_ago)
        for _ in range(rng.randint(6, 13)):
            k += 1
            late = rng.random() < 0.06
            delay = rng.choice([12, 18, 25, 40, 65]) if late else 0
            s = _shipment(
                rng, k, rng.choice(customers), day, ShipmentStatus.DELIVERED, RiskLevel.LOW, delay
            )
            s.number = f"SL-{30000 + k}"
            s.eta = s.delivery_window_start + timedelta(minutes=delay)
            shipments.append(s)
    for s in shipments:  # dedicated-freight charge: base + per mile + per pallet
        s.rate_amount = Decimal(str(round(180 + s.distance_mi * 9.6 + s.pallets * 6, 2)))
    session.add_all(shipments)
    await session.commit()
    print(f"seeded {len(customers)} customers, {len(shipments)} shipments")
    return shipments


async def seed_control(control: AsyncSession, db_name: str) -> None:
    """Demo company, its registry entry, and sign-in accounts in the control database."""
    for model in (AuthSession, Membership, Invitation, TrackingIndex, TenantDatabase):
        await control.execute(delete(model).where(model.tenant_id == DEMO_TENANT_ID))
    emails = [u[0] for u in DEMO_USERS]
    demo_user_ids = select(User.id).where(User.email.in_(emails))
    # SQLite doesn't enforce ON DELETE CASCADE by default, so clear dependents explicitly.
    for model in (RecoveryCode, PasswordResetToken):
        await control.execute(delete(model).where(model.user_id.in_(demo_user_ids)))
    await control.execute(delete(User).where(User.email.in_(emails)))
    await control.execute(delete(Organization).where(Organization.id == DEMO_TENANT_ID))
    await control.flush()

    control.add(Organization(id=DEMO_TENANT_ID, name=DEMO_COMPANY, slug="bayline-demo"))
    await control.flush()
    control.add(registry_row(DEMO_TENANT_ID, db_name))
    password_hash = hash_password(DEMO_PASSWORD)
    for email, name, role in DEMO_USERS:
        user = User(email=email, name=name, password_hash=password_hash)
        control.add(user)
        await control.flush()
        control.add(Membership(user_id=user.id, tenant_id=DEMO_TENANT_ID, role=role))
    await control.commit()
    print(f"demo company {DEMO_COMPANY!r} with {len(DEMO_USERS)} accounts")


async def ensure_demo_accounts(control: AsyncSession) -> int:
    """Adds any missing demo account (and its membership) without touching existing data."""
    added = 0
    password_hash = hash_password(DEMO_PASSWORD)
    for email, name, role in DEMO_USERS:
        user = await control.scalar(select(User).where(User.email == email))
        if user is None:
            user = User(email=email, name=name, password_hash=password_hash)
            control.add(user)
            await control.flush()
            added += 1
        member = await control.scalar(
            select(Membership).where(
                Membership.user_id == user.id, Membership.tenant_id == DEMO_TENANT_ID
            )
        )
        if member is None:
            control.add(Membership(user_id=user.id, tenant_id=DEMO_TENANT_ID, role=role))
    await control.commit()
    return added


async def seed_company(session: AsyncSession) -> None:
    """Company profile, locations and service area for the demo workspace."""
    profile = await get_profile(session, DEMO_TENANT_ID)
    for field, value in dict(
        legal_name=f"{DEMO_COMPANY}, Inc.",
        tagline="Regional carrier · Oakland, California",
        founded_year=2011,
        usdot_number="3184207",
        mc_number="MC-1120458",
        headquarters="1450 Maritime St, Oakland, CA 94607",
        phone="(510) 555-0100",
        website="bayline.example",
        time_zone="America/Los_Angeles",
        operating_days=["mon", "tue", "wed", "thu", "fri", "sat"],
        opens_at="05:00",
        closes_at="21:00",
        service_area=[
            "Alameda",
            "Contra Costa",
            "San Joaquin",
            "Sacramento",
            "Santa Clara",
            "Solano",
            "Yolo",
        ],
        sender_name=f"{DEMO_COMPANY.split(' ')[0]} Dispatch",
        reply_to="dispatch@bayline.example",
        sms_number="(510) 555-0142",
        billing_contact="Olivia Grant",
        invoice_email="billing@bayline.example",
        billing_address="1450 Maritime St, Oakland, CA 94607",
    ).items():
        setattr(profile, field, value)
    for name, kind, line1, city, postal, docks, hq in (
        ("Oakland DC", "dc", "1450 Maritime St", "Oakland", "94607", 12, True),
        ("Sacramento Hub", "hub", "3801 Industrial Blvd", "West Sacramento", "95691", 8, False),
        ("Stockton DC", "cross_dock", "2120 Navy Dr", "Stockton", "95206", 10, False),
        ("San Jose Hub", "hub", "1880 Lundy Ave", "San Jose", "95131", 6, False),
    ):
        session.add(
            Location(
                tenant_id=DEMO_TENANT_ID,
                name=name,
                kind=kind,
                line1=line1,
                city=city,
                region="CA",
                postal_code=postal,
                docks=docks,
                is_headquarters=hq,
            )
        )
    await session.commit()


async def main() -> None:
    if "--accounts" in sys.argv:  # add missing demo accounts only; keep all data
        async with control_sessionmaker()() as control:
            print(f"added {await ensure_demo_accounts(control)} demo accounts")
        await reset_engines()
        return
    db_name = tenant_db_name(DEMO_TENANT_ID)
    await create_tenant_database(DEMO_TENANT_ID)  # idempotent: creates if missing, migrates
    async with control_sessionmaker()() as control:
        await seed_control(control, db_name)
    async with open_tenant_session(db_name) as session:
        shipments = await seed_business(session)
        await seed_fleet(session)
        await seed_company(session)
    async with control_sessionmaker()() as control:
        for s in shipments:
            await register_tracking_number(control, DEMO_TENANT_ID, s.tracking_number, s.carrier)
        await control.commit()
    await reset_engines()


if __name__ == "__main__":
    asyncio.run(main())
