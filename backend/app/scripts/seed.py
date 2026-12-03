"""Seed a demo company: python -m app.scripts.seed

Creates the company in the control database, provisions its own database, fills it with
customers and shipments, and adds demo sign-in accounts. Idempotent: re-running replaces
only the demo company's data.

Local demo sign-in (development only, never use outside a local machine): one account per
role, listed in app/modules/identity/demo.py with their shared password. The sign-in page shows
a button for each.

Add missing demo accounts to an existing demo company, keeping all its data:
  python -m app.scripts.seed --accounts

Demo warehouse, products, a store with open orders and $25 of label credit (adds what's
missing; everything already there is kept):
  python -m app.scripts.seed --store

Customer portal demo accounts (read-only, one demo customer each; same password, listed in
demo.py; the portal sign-in page at /portal/bayline-demo shows a button for each):
  python -m app.scripts.seed --portal

Past deliveries with real lateness (in place, keeping everything else), their ratings to match,
and the prediction models trained on them:
  python -m app.scripts.seed --history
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
from app.modules.ai.models import AgentSuggestion
from app.modules.crm.models import Contact, Customer, CustomerStatus, CustomerTier
from app.modules.fleet.backfill import backfill_fleet
from app.modules.fleet.models import Driver, Vehicle
from app.modules.identity.demo import (
    DEMO_ACCOUNTS,
    DEMO_COMPANY,
    DEMO_PASSWORD,
    DEMO_PORTAL_ACCOUNTS,
    DEMO_TENANT_ID,
)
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
from app.modules.portal.models import PortalSession, PortalToken, PortalUser
from app.modules.routeplans.models import PlanStatus, RoutePlan, RouteStop
from app.modules.shipments.models import RiskLevel, Shipment, ShipmentEvent, ShipmentStatus
from app.modules.tracking.api import register_tracking_number
from app.modules.tracking.models import TrackingIndex
from app.modules.workspace.models import CompanyProfile, Location
from app.modules.workspace.service import get_profile
from app.scripts.seed_documents import seed_documents
from app.scripts.seed_feedback import seed_feedback
from app.scripts.seed_history import seed_delivery_history, train_models
from app.scripts.seed_store import clear_store_demo, seed_demo_credit, seed_store_demo
from app.scripts.seed_vehicle_photos import seed_vehicle_photos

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
    await session.flush()
    await align_loads(session)
    await session.commit()
    await seed_route_plans(session)


def equipment_for(kind: str) -> str:
    """The equipment a load on this vehicle really uses."""
    k = kind.lower()
    if "reefer" in k:
        return "Reefer 53'"
    if "sprinter" in k or "van" in k:
        return "Sprinter"
    if "box" in k:
        return "Box truck 24'" if "24" in k else "Box truck 26'"
    return "Dry van 53'"  # day cabs and sleepers pull a dry van


async def align_loads(session: AsyncSession) -> None:
    """Make each load fit its truck: matching equipment, and no more pallets than it holds."""
    vehicles = {
        v.id: v
        for v in await session.scalars(select(Vehicle).where(Vehicle.tenant_id == DEMO_TENANT_ID))
    }
    for s in await session.scalars(
        select(Shipment).where(
            Shipment.tenant_id == DEMO_TENANT_ID, Shipment.vehicle_id.is_not(None)
        )
    ):
        v = vehicles.get(s.vehicle_id)
        if v is None:
            continue
        s.equipment = equipment_for(v.kind)
        if v.capacity_pallets and s.pallets > v.capacity_pallets:
            per = s.weight_lb / s.pallets if s.pallets else 0
            s.pallets = v.capacity_pallets
            s.weight_lb = int(per * s.pallets)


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
    from zoneinfo import ZoneInfo

    # Plan dates are the company's days (Oakland time), as the planner and Route agent read them.
    today = datetime.now(ZoneInfo("America/Los_Angeles")).date()
    customers = {c.name.split()[0]: c.id for c in await session.scalars(select(Customer))}
    drivers = {d.name: d.id for d in await session.scalars(select(Driver))}
    vehicles = {v.code: v.id for v in await session.scalars(select(Vehicle))}
    hhmm = lambda s: time.fromisoformat(s)  # noqa: E731
    for n, (name, day, depart, driver, vehicle, stops) in enumerate(ROUTE_PLANS):
        plan = RoutePlan(
            tenant_id=DEMO_TENANT_ID,
            code=f"R-{1042 + n}",
            name=name,
            plan_date=today + timedelta(days=day),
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
    await clear_store_demo(session, everything=True)  # points at what's replaced here
    for model in (
        # Agent suggestions point at the shipments, drivers and vehicles replaced below; the
        # agents write fresh ones on their next run.
        AgentSuggestion,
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
    portal_ids = select(PortalUser.id).where(PortalUser.tenant_id == DEMO_TENANT_ID)
    for model in (PortalSession, PortalToken):
        await control.execute(delete(model).where(model.portal_user_id.in_(portal_ids)))
    await control.execute(delete(PortalUser).where(PortalUser.tenant_id == DEMO_TENANT_ID))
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


async def ensure_portal_accounts(control: AsyncSession, session: AsyncSession) -> int:
    """Customer portal demo accounts (one per demo customer listed), same demo password.
    Existing ones are switched back on and given the demo password again."""
    added = 0
    password_hash = hash_password(DEMO_PASSWORD)
    for email, name, customer_name in DEMO_PORTAL_ACCOUNTS:
        customer = await session.scalar(
            select(Customer).where(
                Customer.tenant_id == DEMO_TENANT_ID, Customer.name == customer_name
            )
        )
        if customer is None:
            continue
        u = await control.scalar(
            select(PortalUser).where(
                PortalUser.tenant_id == DEMO_TENANT_ID, PortalUser.email == email
            )
        )
        if u is None:
            u = PortalUser(tenant_id=DEMO_TENANT_ID, email=email)
            control.add(u)
            added += 1
        u.customer_id = customer.id
        u.name = name
        u.password_hash = password_hash
        u.is_active = True
        u.invited_by = "Demo"
    await control.commit()
    return added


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


async def seed_driver_profiles(session: AsyncSession) -> None:
    """Licence, pay and onboarding details for the demo drivers, plus one new hire who is still
    onboarding. Only fills drivers that have no CDL number yet."""
    today = date.today()
    drivers = list(await session.scalars(select(Driver).where(Driver.tenant_id == DEMO_TENANT_ID)))
    for d in drivers:
        if d.cdl_number:
            continue
        rng = random.Random(d.code)
        d.cdl_number = f"D{rng.randint(1_000_000, 9_999_999)}"
        d.cdl_state = "CA"
        d.date_of_birth = date(rng.randint(1968, 1996), rng.randint(1, 12), rng.randint(1, 28))
        d.years_driving = rng.randint(3, 24)
        d.endorsements = rng.choice([[], [], ["tanker"], ["hazmat", "tanker"], ["doubles_triples"]])
        d.languages = rng.choice(["English", "English, Spanish", "English", "English, Tagalog"])
        d.preferred_contact = rng.choice(["sms", "sms", "phone", "email"])
        d.driver_type = rng.choice(["company"] * 5 + ["owner_operator"])
        d.pay_rate = f"${rng.choice(['0.56', '0.58', '0.61', '0.64'])} per mile"
        d.hos_rule = "us_70_8"
        d.fuel_card = f"WEX ···{rng.randint(1000, 9999)}"
        d.checks = {
            k: {"status": "done", "note": "", "at": (d.hired_on or today).isoformat(), "by": ""}
            for k in ("cdl_verified", "medical_card", "mvr", "drug_test", "clearinghouse")
        }
    if not any(d.name == "Jordan Ellis" for d in drivers):
        session.add(
            Driver(
                tenant_id=DEMO_TENANT_ID,
                code="DRV-2900",
                name="Jordan Ellis",
                phone="(510) 555-0187",
                email="jordan.ellis@bayline.example.com",
                home_base="Oakland DC",
                license_class="CDL-A",
                license_expires_on=today + timedelta(days=900),
                medical_expires_on=today + timedelta(days=700),
                hired_on=today + timedelta(days=7),
                cdl_number="D4471902",
                cdl_state="CA",
                endorsements=["hazmat"],
                years_driving=6,
                pay_rate="$0.58 per mile",
                onboarding=True,
                checks={
                    "cdl_verified": {"status": "done", "at": today.isoformat(), "by": ""},
                    "medical_card": {"status": "done", "at": today.isoformat(), "by": ""},
                    "mvr": {"status": "done", "note": "Clean", "at": today.isoformat(), "by": ""},
                    "tsa": {
                        "status": "attention",
                        "note": "Waiting for the TSA letter",
                        "at": today.isoformat(),
                        "by": "",
                    },
                },
                notes="Starts next week. Ride along with Elena for the first two loads.",
            )
        )
    await session.commit()


INBOX_TEMPLATES = [
    # name, subject, body, auto_send (recorded preference only)
    (
        "ETA update",
        "{shipment} ETA update",
        "Hi {first name},\n\n{shipment} is on its way and is now expected at {eta}. We'll let "
        "you know if anything changes.\n\nThanks,\nBayline Dispatch",
        True,
    ),
    (
        "Delay notice",
        "{shipment} is running late",
        "Hi {first name},\n\n{shipment} is running behind schedule. The delivery window was "
        "{window}; we now expect it at {eta}. Sorry for the inconvenience, and we'll keep you "
        "posted.\n\nBayline Dispatch",
        False,
    ),
    (
        "Delivery confirmation",
        "{shipment} delivered",
        "Hi {first name},\n\n{shipment} has been delivered. Thank you for shipping with "
        "us.\n\nBayline Dispatch",
        True,
    ),
    (
        "Dock appointment request",
        "Dock appointment for {shipment}",
        "Hi {first name},\n\nWe'd like to book a dock appointment for {shipment}. {driver} can "
        "arrive within {window}. Could you confirm a time that works for your receiving "
        "team?\n\nThanks,\nBayline Dispatch",
        False,
    ),
    (
        "Exception apology",
        "About {shipment}",
        "Hi {first name},\n\nI'm sorry about the trouble with {shipment}. We're working on it "
        "now and I'll send you the new delivery time as soon as it's confirmed.\n\nBayline "
        "Dispatch",
        False,
    ),
]


async def seed_inbox(session: AsyncSession) -> None:
    """Sample conversations linked to the real demo customers, contacts, drivers and shipments
    (times relative to now), plus five message templates. Re-running replaces the demo threads;
    templates that already exist are kept as they are."""
    import uuid
    from zoneinfo import ZoneInfo

    from app.modules.inbox.models import Conversation, Message, MessageTemplate
    from app.modules.inbox.service import fmt_eta

    t = DEMO_TENANT_ID
    tz = ZoneInfo("America/Los_Angeles")
    await session.execute(delete(Message).where(Message.tenant_id == t))
    await session.execute(delete(Conversation).where(Conversation.tenant_id == t))
    now = utcnow().replace(second=0, microsecond=0)
    customers = {
        c.name.split()[0]: c
        for c in await session.scalars(select(Customer).where(Customer.tenant_id == t))
    }
    ships = list(await session.scalars(select(Shipment).where(Shipment.tenant_id == t)))
    drivers = {
        d.name: d for d in await session.scalars(select(Driver).where(Driver.tenant_id == t))
    }
    moving = (ShipmentStatus.PICKED_UP, ShipmentStatus.IN_TRANSIT, ShipmentStatus.OUT_FOR_DELIVERY)

    def pick(customer: Customer | None, statuses, latest: bool = False) -> Shipment | None:
        mine = [s for s in ships if customer and s.customer_id == customer.id]
        mine = [s for s in mine if s.status in statuses]
        if latest:
            mine.sort(key=lambda s: s.delivery_window_start, reverse=True)
        else:
            mine.sort(key=lambda s: (-s.delay_minutes, s.delivery_window_start))
        return mine[0] if mine else None

    count = 0

    def thread(
        kind: str,
        subject: str,
        msgs: list[tuple],
        *,
        customer: Customer | None = None,
        driver: Driver | None = None,
        shipment: Shipment | None = None,
        unread: bool = False,
        archived: bool = False,
    ) -> None:
        """msgs: (minutes ago, direction, author, author kind, body[, approved by])"""
        nonlocal count
        contact = next((x for x in customer.contacts if x.is_primary), None) if customer else None
        to = contact.email if contact else driver.email if driver else ""
        cid = uuid.uuid4()
        rows = [
            Message(
                tenant_id=t,
                conversation_id=cid,
                direction=direction,
                channel="note" if direction == "note" or kind == "internal" else "email",
                author_name=author,
                author_kind=author_kind,
                approved_by=rest[0] if rest else "",
                to_address=to if direction == "out" else "",
                subject=subject if direction in ("in", "out") else "",
                body=body,
                sent_at=now - timedelta(minutes=ago),
            )
            for ago, direction, author, author_kind, body, *rest in msgs
        ]
        last = rows[-1]
        session.add(
            Conversation(
                id=cid,
                tenant_id=t,
                kind=kind,
                customer_id=customer.id if customer else None,
                contact_id=contact.id if contact else None,
                driver_id=driver.id if driver else None,
                shipment_id=shipment.id if shipment else None,
                name=contact.name if contact else driver.name if driver else "Team",
                subject=subject,
                channel="note" if kind == "internal" else "email",
                status="archived" if archived else "open",
                last_message_at=last.sent_at,
                last_preview=(
                    ("Note: " if last.direction == "note" else "") + " ".join(last.body.split())
                )[:300],
                unread=unread,
                created_at=rows[0].sent_at,
            )
        )
        session.add_all(rows)
        count += 1

    # Harborline: a customer asking about today's arrival, the agent's reply, their answer.
    harbor = customers.get("Harborline")
    s = pick(harbor, moving)
    if harbor and s and s.eta:
        eta, cutoff = fmt_eta(s.eta, tz), fmt_eta(s.delivery_window_end, tz)
        thread(
            "customer",
            f"Arrival time for {s.number}",
            [
                (
                    32,
                    "in",
                    "Laura Bennett",
                    "customer",
                    f"Can you confirm the arrival time for {s.number} to {s.destination_city}? "
                    f"Our receiving team leaves the dock at {cutoff}.",
                ),
                (
                    28,
                    "out",
                    "Customer agent",
                    "agent",
                    f"Hi Laura, {s.number} is on its way to {s.destination_name} and is "
                    f"expected at {eta}. We'll let you know right away if that changes.\n\n"
                    "Bayline Dispatch",
                    "Omar Siddiqui",
                ),
                (
                    19,
                    "in",
                    "Laura Bennett",
                    "customer",
                    f"Thanks. If it lands after {cutoff} we would need to move it to tomorrow "
                    "at 8 AM.",
                ),
            ],
            customer=harbor,
            shipment=s,
            unread=True,
        )
        driver = drivers.get(s.driver_name)
        if driver:
            thread(
                "driver",
                f"{s.number} to {s.destination_city}",
                [
                    (
                        24,
                        "out",
                        "Omar Siddiqui",
                        "person",
                        f"Hi {driver.name.split()[0]}, Harborline needs {s.number} at "
                        f"{s.destination_name} before {cutoff}. How's traffic looking?",
                    ),
                    (
                        16,
                        "in",
                        driver.name,
                        "driver",
                        "Copy that. Moving fine right now, I'll call if anything slows me down.",
                    ),
                ],
                driver=driver,
                shipment=s,
                unread=True,
            )

    northgate = customers.get("Northgate")
    if northgate:
        thread(
            "customer",
            "Extra pallets on Thursday",
            [
                (
                    125,
                    "in",
                    "Kevin Walsh",
                    "customer",
                    "Can we add 6 pallets to Thursday's Stockton run?",
                )
            ],
            customer=northgate,
            unread=True,
        )

    bluewater = customers.get("Bluewater")
    s = pick(bluewater, moving + (ShipmentStatus.ASSIGNED, ShipmentStatus.BOOKED))
    if bluewater and s:
        thread(
            "customer",
            f"Reschedule {s.number}",
            [
                (
                    140,
                    "in",
                    "Grace Okafor",
                    "customer",
                    f"Please move our {s.destination_city} drop ({s.number}) to tomorrow "
                    "morning if possible.",
                ),
                (
                    131,
                    "note",
                    "Marcus Webb",
                    "person",
                    "Checking with dispatch whether we have a driver for a first-thing "
                    "delivery tomorrow before we confirm.",
                ),
            ],
            customer=bluewater,
            shipment=s,
        )

    failed = next((x for x in ships if x.status == ShipmentStatus.FAILED), None)
    owner = next((c for c in customers.values() if failed and c.id == failed.customer_id), None)
    if failed and owner:
        first = owner.contacts[0].name.split()[0] if owner.contacts else "the customer"
        thread(
            "customer",
            f"Failed delivery of {failed.number}",
            [
                (
                    55,
                    "event",
                    "Lanewise",
                    "system",
                    f"{failed.number} delivery failed"
                    + (f": {failed.status_note}" if failed.status_note else ""),
                ),
                (
                    48,
                    "note",
                    "Omar Siddiqui",
                    "person",
                    f"Receiver wasn't on site at {failed.destination_name}. I'll call {first} "
                    "to book a redelivery.",
                ),
            ],
            customer=owner,
            shipment=failed,
            unread=True,
        )

    vantage = customers.get("Vantage")
    s = pick(vantage, (ShipmentStatus.DELIVERED,), latest=True)
    if vantage and s:
        thread(
            "customer",
            f"{s.number} delivered",
            [
                (
                    190,
                    "out",
                    "Marcus Webb",
                    "person",
                    f"Hi Priya, {s.number} has been delivered to {s.destination_name}. "
                    "Thanks for shipping with us.\n\nBayline Dispatch",
                ),
                (
                    172,
                    "in",
                    "Priya Desai",
                    "customer",
                    "POD received, thank you for the quick turnaround!",
                ),
            ],
            customer=vantage,
            shipment=s,
        )

    summit = customers.get("Summit")
    if summit:
        thread(
            "customer",
            "Reefer temperatures",
            [
                (
                    60 * 22,
                    "in",
                    "Chris Morgan",
                    "customer",
                    "Could you share reefer temperature readings for this week's loads?",
                ),
                (
                    60 * 21,
                    "note",
                    "Marcus Webb",
                    "person",
                    "Reefer temperatures aren't recorded in Lanewise. Asking the drivers for "
                    "their unit printouts, then I'll reply.",
                ),
            ],
            customer=summit,
        )

    meridian = customers.get("Meridian")
    if meridian:
        thread(
            "customer",
            "Q1 rate card",
            [
                (
                    60 * 72,
                    "in",
                    "Elena Ruiz",
                    "customer",
                    "Confirming the revised rate card for Q1.",
                ),
                (
                    60 * 70,
                    "out",
                    "Sarah Lin",
                    "person",
                    "Thanks Elena, received and filed. We'll apply it from January 1.\n\n"
                    "Bayline Dispatch",
                ),
            ],
            customer=meridian,
            archived=True,
        )

    luis = drivers.get("Luis Herrera")
    if luis:
        thread(
            "driver",
            "Valley run today",
            [
                (
                    60 * 5,
                    "out",
                    "Omar Siddiqui",
                    "person",
                    "Morning Luis, the Valley run (R-1043) leaves Stockton DC at 6:30. Five "
                    "stops, Tracy first.",
                ),
                (60 * 5 - 9, "in", "Luis Herrera", "driver", "Got it, heading over now."),
            ],
            driver=luis,
        )

    thread(
        "internal",
        "Oakland DC dock schedule",
        [
            (
                95,
                "note",
                "Marcus Webb",
                "person",
                "Dock 4 at Oakland DC is closed for repairs this afternoon. Send inbound drops "
                "to docks 5 and 6.",
            ),
            (88, "note", "Omar Siddiqui", "person", "Noted, I've told the drivers on the loop."),
        ],
    )

    existing = set(
        await session.scalars(select(MessageTemplate.name).where(MessageTemplate.tenant_id == t))
    )
    for name, subject, body, auto in INBOX_TEMPLATES:
        if name not in existing:
            session.add(
                MessageTemplate(
                    tenant_id=t,
                    name=name,
                    channel="email",
                    subject=subject,
                    body=body,
                    auto_send=auto,
                    use_count=0,
                )
            )
    await session.commit()
    print(f"seeded {count} conversations, {len(INBOX_TEMPLATES)} templates")


# name: legal name, website, industry, HQ, terms, credit limit, weekly report, owner, notes,
#       extra contacts (name, title, role), locations (name, line1, city, postal, hours, dock),
#       contracts (name, started months ago, renews in days)
CUSTOMER_PROFILES: dict[str, dict] = {
    "Harborline Retail": dict(
        legal_name="Harborline Retail Group, Inc.",
        website="harborline.example",
        industry="Retail",
        headquarters="500 Embarcadero, Oakland, CA 94607",
        payment_terms="Net 45",
        credit_limit=250000,
        weekly_report=True,
        owner="Elena Ruiz",
        notes="Store deliveries need a 30-minute call-ahead.",
        contacts=[("Dana Liu", "Accounts Payable", "billing")],
        locations=[
            (
                "Harborline DC",
                "1 Harbor Way",
                "Oakland",
                "94607",
                "Mon–Sat 5:00–15:00",
                "Doors 4–9",
            ),
            ("Store 12", "865 Market St", "San Francisco", "94103", "Mon–Fri 6:00–10:00", ""),
            ("Store 31", "1 Stoneridge Mall Rd", "Pleasanton", "94588", "Daily 6:00–11:00", ""),
        ],
        contracts=[("Master services agreement", 22, 41), ("2026 rate schedule", 11, 210)],
    ),
    "Northgate Supply": dict(
        legal_name="Northgate Supply Co.",
        website="northgate.example",
        industry="Manufacturing",
        headquarters="3801 Industrial Blvd, Sacramento, CA 95814",
        payment_terms="Net 30",
        credit_limit=180000,
        weekly_report=True,
        owner="Omar Siddiqui",
        contacts=[("Luis Ortega", "Shipping Supervisor", "operations")],
        locations=[
            (
                "Sacramento plant",
                "3801 Industrial Blvd",
                "Sacramento",
                "95814",
                "Mon–Fri 7:00–16:00",
                "Forklift on site; 2 docks",
            ),
            ("Tracy DC", "2900 W Grant Line Rd", "Tracy", "95304", "Mon–Fri 6:00–14:00", ""),
        ],
        contracts=[("Dedicated lane agreement", 30, 300)],
    ),
    "Vantage Commerce": dict(
        legal_name="Vantage Commerce LLC",
        website="vantage.example",
        industry="Retail",
        headquarters="44700 Industrial Dr, Fremont, CA 94538",
        payment_terms="Net 30",
        credit_limit=75000,
        owner="Marcus Webb",
        locations=[
            (
                "Fremont fulfillment",
                "44700 Industrial Dr",
                "Fremont",
                "94538",
                "Mon–Fri 8:00–17:00",
                "Appointment required",
            ),
        ],
        contracts=[],
    ),
    "Cedar Home Goods": dict(
        legal_name="Cedar Home Goods, Inc.",
        website="cedarhome.example",
        industry="Retail",
        headquarters="2120 Navy Dr, Stockton, CA 95206",
        payment_terms="Net 60",
        credit_limit=60000,
        owner="Omar Siddiqui",
        notes="Two late deliveries flagged in October; review on-time weekly.",
        contacts=[("Mia Torres", "Billing Specialist", "billing")],
        locations=[
            (
                "Stockton DC",
                "2120 Navy Dr",
                "Stockton",
                "95206",
                "Mon–Fri 6:00–13:00",
                "Liftgate needed at door 2",
            ),
            ("Store 4", "5130 Pacific Ave", "Stockton", "95207", "Tue/Thu 7:00–10:00", ""),
        ],
        contracts=[("Service agreement", 14, 25)],
    ),
    "Bluewater Distribution": dict(
        legal_name="Bluewater Distribution Partners",
        website="bluewater.example",
        industry="Food service",
        headquarters="4500 Park Rd, Benicia, CA 94510",
        payment_terms="Net 30",
        credit_limit=90000,
        owner="Hana Kim",
        locations=[
            ("Benicia DC", "4500 Park Rd", "Benicia", "94510", "Mon–Fri 5:00–13:00", ""),
            ("Napa cross-dock", "100 Cushing Way", "Napa", "94558", "Mon–Sat 6:00–12:00", ""),
        ],
        contracts=[("Pilot agreement", 4, 55)],
    ),
    "Meridian Health Supply": dict(
        legal_name="Meridian Health Supply Corp.",
        website="meridianhealth.example",
        industry="Healthcare supply",
        headquarters="2000 Cesar Chavez, San Francisco, CA 94124",
        payment_terms="Net 45",
        credit_limit=300000,
        weekly_report=True,
        owner="Hana Kim",
        contacts=[
            ("Owen Park", "Receiving Manager", "operations"),
            ("Ava Brooks", "AP Lead", "billing"),
        ],
        locations=[
            (
                "SF clinic hub",
                "2000 Cesar Chavez",
                "San Francisco",
                "94124",
                "Mon–Fri 7:00–15:00",
                "Temperature log at handoff",
            ),
            (
                "Oakland clinic",
                "300 Frank H Ogawa Plz",
                "Oakland",
                "94612",
                "Mon–Fri 8:00–12:00",
                "",
            ),
            ("Fremont clinic", "39100 Argonaut Way", "Fremont", "94538", "Mon–Fri 8:00–12:00", ""),
        ],
        contracts=[("Master services agreement", 36, 120), ("Cold-chain addendum", 8, 18)],
    ),
    "Summit Fresh Foods": dict(
        legal_name="Summit Fresh Foods, Inc.",
        website="summitfresh.example",
        industry="Grocery · chilled",
        headquarters="1100 N Tracy Blvd, Tracy, CA 95376",
        payment_terms="Net 15",
        credit_limit=40000,
        owner="Elena Ruiz",
        notes="Reefer units only; pre-cool to 34°F.",
        locations=[
            (
                "Tracy cold store",
                "1100 N Tracy Blvd",
                "Tracy",
                "95376",
                "Daily 4:00–12:00",
                "Reefer plug-in at doors 1–3",
            ),
        ],
        contracts=[("Cold-chain service agreement", 10, 33)],
    ),
    "Golden Valley Grocers": dict(
        legal_name="Golden Valley Grocers Cooperative",
        website="goldenvalley.example",
        industry="Grocery · chilled",
        headquarters="500 J St, Sacramento, CA 95814",
        payment_terms="Prepaid",
        credit_limit=None,
        owner="Marcus Webb",
        locations=[
            ("Sacramento warehouse", "500 J St", "Sacramento", "95814", "Mon–Fri 6:00–14:00", ""),
            ("Store 7", "1300 1st St", "Napa", "94559", "Mon–Sat 7:00–10:00", ""),
        ],
        contracts=[],
    ),
}


async def seed_customer_profiles(session: AsyncSession) -> None:
    """Profile fields, contact roles, locations and contracts for the demo customers."""
    from app.modules.crm.models import ContactRole, CustomerContract, CustomerLocation

    async with control_sessionmaker()() as control:
        owners = {
            u.name: u.id
            for u in await control.scalars(
                select(User).where(User.email.in_([e for e, _, _ in DEMO_ACCOUNTS]))
            )
        }
    for model in (CustomerLocation, CustomerContract):
        await session.execute(delete(model).where(model.tenant_id == DEMO_TENANT_ID))
    today = utcnow().date()
    customers = await session.scalars(select(Customer).where(Customer.tenant_id == DEMO_TENANT_ID))
    for c in customers:
        p = CUSTOMER_PROFILES.get(c.name)
        if p is None:
            continue
        for f in ("legal_name", "website", "industry", "headquarters", "payment_terms"):
            setattr(c, f, p[f])
        c.credit_limit = Decimal(p["credit_limit"]) if p["credit_limit"] else None
        c.notes = p.get("notes", "")
        c.weekly_report = p.get("weekly_report", False)
        c.account_owner = p["owner"]
        c.account_owner_id = owners.get(p["owner"])
        domain = c.name.split()[0].lower()
        for contact in c.contacts:
            if contact.is_primary:
                contact.role = ContactRole.PRIMARY
        have = {x.name for x in c.contacts}
        for name, title, role in p.get("contacts", []):
            if name not in have:
                c.contacts.append(
                    Contact(
                        tenant_id=DEMO_TENANT_ID,
                        name=name,
                        title=title,
                        email=f"{name.split()[0].lower()}@{domain}.example",
                        role=role,
                        is_primary=False,
                    )
                )
        for name, line1, city, postal, hours, dock in p["locations"]:
            session.add(
                CustomerLocation(
                    tenant_id=DEMO_TENANT_ID,
                    customer_id=c.id,
                    name=name,
                    line1=line1,
                    city=city,
                    region="CA",
                    postal_code=postal,
                    receiving_hours=hours,
                    dock_notes=dock,
                )
            )
        for name, months_ago, renews_in in p["contracts"]:
            session.add(
                CustomerContract(
                    tenant_id=DEMO_TENANT_ID,
                    customer_id=c.id,
                    name=name,
                    starts_on=today - timedelta(days=30 * months_ago),
                    renews_on=today + timedelta(days=renews_in),
                )
            )
    await session.commit()
    print(f"seeded profiles for {len(CUSTOMER_PROFILES)} customers")


# Vehicle specs by make: engine, GVWR (lb), axles, mpg, fuel type, miles a week.
VEHICLE_SPECS = {
    "Peterbilt": ("PACCAR MX-13", 80_000, 3, 6.4, "diesel", 1_350),
    "Kenworth": ("PACCAR MX-13", 80_000, 3, 6.7, "diesel", 1_300),
    "Freightliner": ("Detroit DD15", 80_000, 3, 6.9, "diesel", 1_200),
    "Volvo": ("Volvo D13", 80_000, 3, 7.1, "renewable_diesel", 1_100),
    "International": ("Cummins X15", 80_000, 3, 6.6, "diesel", 1_150),
    "Isuzu": ("Isuzu 4HK1-TC", 33_000, 2, 9.8, "diesel", 700),
    "Hino": ("Hino J08E", 26_000, 2, 10.4, "renewable_diesel", 650),
    "Mercedes-Benz": ("OM654 2.0L", 11_030, 2, 17.5, "diesel", 600),
}
FUEL_STOPS = [
    "Oakland DC fuel island",
    "Pilot · Tracy",
    "Love's · Stockton",
    "Flying J · Lodi",
    "Chevron · San Leandro",
    "TA · Livermore",
]


async def seed_vehicle_maintenance(session: AsyncSession) -> None:
    """Specs, service history (done and booked) and ~9 weeks of fuel fills for the demo
    vehicles, worked back from each vehicle's odometer so fuel economy and cost per mile
    compute. Replaces only the demo company's service records and fuel log."""
    from datetime import UTC

    from app.modules.fleet.maintenance import FuelLog, ServiceRecord, ServiceStatus

    for model in (FuelLog, ServiceRecord):
        await session.execute(delete(model).where(model.tenant_id == DEMO_TENANT_ID))
    today = utcnow().date()
    vehicles = list(
        await session.scalars(
            select(Vehicle).where(Vehicle.tenant_id == DEMO_TENANT_ID, Vehicle.is_active.is_(True))
        )
    )
    # 08:00 in California, stored in UTC.
    at_8 = lambda d: datetime.combine(d, time(16, 0), tzinfo=UTC)  # noqa: E731
    for i, v in enumerate(sorted(vehicles, key=lambda x: x.code)):
        rng = random.Random(f"maint-{v.code}")
        engine, gvwr, axles, mpg, fuel, weekly = VEHICLE_SPECS.get(
            v.make, ("", None, None, 8.0, "diesel", 800)
        )
        tractor = gvwr == 80_000
        v.engine = v.engine or engine
        v.fuel_type, v.gvwr_lb, v.axles = fuel, gvwr, axles
        v.plate_state = "CA"
        v.ownership = rng.choice(["owned", "owned", "owned", "leased"])
        v.in_service_on = date(v.year or 2021, rng.randint(1, 12), 1)
        v.trailer = f"T-{rng.randint(410, 489)}" if tractor else ""
        v.eld_device = f"Motive Vehicle Gateway ···{rng.randint(1000, 9999)}"
        v.toll_tag = f"FasTrak ···{rng.randint(1000, 9999)}"
        v.insurance_policy = f"GW-CA-{rng.randint(100000, 999999)}"
        v.pm_interval_mi = 15_000
        # A couple of renewals coming up; the rest are well in date.
        v.registration_expires_on = today + timedelta(days=18 if i == 1 else rng.randint(60, 330))
        v.insurance_expires_on = today + timedelta(days=rng.randint(90, 360))
        v.inspection_due_on = today + timedelta(days=12 if i == 3 else rng.randint(45, 340))
        per_day = weekly / 7

        # Fuel: every 5-8 days back from a day or two ago, about 9 weeks.
        price = Decimal("4.89") if fuel == "renewable_diesel" else Decimal("5.09")
        odo, when = v.odometer_mi - rng.randint(40, 180), today - timedelta(days=rng.randint(1, 2))
        fills: list[tuple[date, int]] = []
        while when >= today - timedelta(days=63):
            fills.append((when, odo))
            gap = rng.randint(5, 8)
            when -= timedelta(days=gap)
            odo -= int(gap * per_day * rng.uniform(0.85, 1.15))
        for n, (filled_on, reading) in enumerate(fills):
            previous = fills[n + 1][1] if n + 1 < len(fills) else reading - int(6 * per_day)
            gallons = Decimal(str(round((reading - previous) / (mpg * rng.uniform(0.95, 1.05)), 1)))
            unit = price + Decimal(str(round(rng.uniform(-0.15, 0.2), 2)))
            session.add(
                FuelLog(
                    tenant_id=DEMO_TENANT_ID,
                    vehicle_id=v.id,
                    filled_on=filled_on,
                    gallons=gallons,
                    cost=(gallons * unit).quantize(Decimal("0.01")),
                    odometer_mi=reading,
                    location=rng.choice(FUEL_STOPS[:3] if i % 2 else FUEL_STOPS[2:]),
                )
            )

        # Service history: the last two PMs, a DOT inspection, and a repair or tires.
        def done(kind, title, reading, cost, shop, extra=(), v=v, per_day=per_day, rng=rng):
            back = max(int((v.odometer_mi - reading) / per_day), 1)
            on = today - timedelta(days=back)
            session.add(
                ServiceRecord(
                    tenant_id=DEMO_TENANT_ID,
                    vehicle_id=v.id,
                    kind=kind,
                    title=title,
                    status=ServiceStatus.DONE,
                    scheduled_for=at_8(on - timedelta(days=rng.choice([0, 0, 1]))),
                    completed_on=on,
                    odometer_mi=reading,
                    cost=Decimal(cost),
                    shop=shop,
                    extra_items=list(extra),
                )
            )

        last_pm = (v.next_service_mi or v.odometer_mi) - 15_000
        big = 3 if tractor else 1
        done("pm_a", "PM-A service", last_pm, 380 + 70 * big + rng.randint(0, 60), v.home_base,
             ["Oil sample"] if tractor else [])  # fmt: skip
        done("pm_b", "PM-B service", last_pm - 15_000, 720 + 160 * big + rng.randint(0, 120),
             v.home_base, ["Brake inspection", "Tire rotation"])  # fmt: skip
        inspected = v.odometer_mi - int((365 - (v.inspection_due_on - today).days) * per_day)
        done("dot_inspection", "Annual DOT inspection", max(inspected, 1_000), 165,
             "Rush Truck Center · Oakland" if tractor else v.home_base)  # fmt: skip
        if i % 3 == 0:
            done("tires", "Replace steer tires", v.odometer_mi - int(rng.randint(4, 20) * per_day),
                 1_180 + 320 * (big - 1), "Bay Area Tire · Hayward", ["Alignment"])  # fmt: skip
        elif i % 3 == 1:
            done("repair", "Replace air dryer cartridge",
                 v.odometer_mi - int(rng.randint(30, 80) * per_day), 410 + rng.randint(0, 90),
                 v.home_base)  # fmt: skip

        # Booked visits for the vehicles whose service date is close.
        if v.next_service_on is not None and v.next_service_on <= today + timedelta(days=14):
            session.add(
                ServiceRecord(
                    tenant_id=DEMO_TENANT_ID,
                    vehicle_id=v.id,
                    kind="pm_a",
                    title="PM-A service",
                    status=ServiceStatus.SCHEDULED,
                    scheduled_for=at_8(max(v.next_service_on, today + timedelta(days=1))),
                    shop=v.home_base,
                    extra_items=["Brake inspection"] if i % 2 else [],
                )
            )
    await session.commit()


async def seed_ai_settings(session: AsyncSession) -> None:
    """AI autonomy defaults for the demo: an approver per area (the demo accounts are created
    again on every seed, so their ids are refreshed), and fleet reminders that run on their
    own. Levels someone already changed are kept."""
    from app.modules.ai import agents as ai_agents

    emails = {
        "dispatch": "dispatch@bayline.example.com",
        "success": "success@bayline.example.com",
        "ops": "ops@bayline.example.com",
    }
    async with control_sessionmaker()() as control:
        ids = {
            email: str(uid)
            for email, uid in await control.execute(
                select(User.email, User.id).where(User.email.in_(list(emails.values())))
            )
        }
    row = await ai_agents.get_settings_row(session, DEMO_TENANT_ID)
    routing = {
        "dispatch": {"user_id": ids.get(emails["dispatch"]), "backup_id": ids.get(emails["ops"])},
        "customer": {"user_id": ids.get(emails["success"]), "backup_id": ids.get(emails["ops"])},
        "fleet": {"user_id": ids.get(emails["ops"])},
    }
    row.approvers = {
        area: {k: v for k, v in conf.items() if v}
        for area, conf in routing.items()
        if conf["user_id"]
    }
    fleet_conf = ai_agents.agent_config(row, "fleet")
    if not fleet_conf.get("levels"):
        levels = {"driver_document": "autonomous", "low_fuel": "autonomous"}
        row.agents = {**(row.agents or {}), "fleet": {**fleet_conf, "levels": levels}}
    await session.commit()


async def main() -> None:
    if "--documents" in sys.argv:  # demo documents only; keeps sign-ins and other data
        async with open_tenant_session(tenant_db_name(DEMO_TENANT_ID)) as session:
            await seed_documents(session, DEMO_TENANT_ID)
        await reset_engines()
        return
    if "--feedback" in sys.argv:  # demo delivery ratings only; keeps sign-ins and other data
        async with open_tenant_session(tenant_db_name(DEMO_TENANT_ID)) as session:
            await seed_feedback(session, DEMO_TENANT_ID)
        await reset_engines()
        return
    if "--photos" in sys.argv:  # demo vehicle photos only; keeps sign-ins and other data
        async with open_tenant_session(tenant_db_name(DEMO_TENANT_ID)) as session:
            await seed_vehicle_photos(session, DEMO_TENANT_ID)
        await reset_engines()
        return
    if "--store" in sys.argv:  # demo warehouse, products and store orders only; replaces them
        async with open_tenant_session(tenant_db_name(DEMO_TENANT_ID)) as session:
            print(await seed_store_demo(session))
            print(await seed_demo_credit(session))
        await reset_engines()
        return
    if "--history" in sys.argv:  # delivery history with lateness, then train; keeps the rest
        async with open_tenant_session(tenant_db_name(DEMO_TENANT_ID)) as session:
            h = await seed_delivery_history(session, DEMO_TENANT_ID)
            print(f"{h.shipments} past deliveries, {h.late} late ({h.late_rate:.0%})")
            print(f"{await seed_feedback(session, DEMO_TENANT_ID)} ratings re-seeded to match")
            print(await train_models(session, DEMO_TENANT_ID))
        await reset_engines()
        return
    if "--portal" in sys.argv:  # customer portal demo accounts only; keep all data
        async with control_sessionmaker()() as control:
            async with open_tenant_session(tenant_db_name(DEMO_TENANT_ID)) as session:
                print(f"added {await ensure_portal_accounts(control, session)} portal accounts")
        await reset_engines()
        return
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
        h = await seed_delivery_history(session, DEMO_TENANT_ID)
        print(f"{h.shipments} past deliveries, {h.late} late ({h.late_rate:.0%})")
        await seed_customer_profiles(session)
        await seed_fleet(session)
        await seed_driver_profiles(session)
        await seed_company(session)
        await seed_vehicle_maintenance(session)
        await seed_vehicle_photos(session, DEMO_TENANT_ID)
        await seed_inbox(session)
        await seed_documents(session, DEMO_TENANT_ID)
        await seed_feedback(session, DEMO_TENANT_ID)
        await seed_ai_settings(session)
        print(await seed_store_demo(session))
        print(await seed_demo_credit(session))
        print(await train_models(session, DEMO_TENANT_ID))
        async with control_sessionmaker()() as control:
            await ensure_portal_accounts(control, session)
    async with control_sessionmaker()() as control:
        for s in shipments:
            await register_tracking_number(control, DEMO_TENANT_ID, s.tracking_number, s.carrier)
        await control.commit()
    await reset_engines()


if __name__ == "__main__":
    asyncio.run(main())
