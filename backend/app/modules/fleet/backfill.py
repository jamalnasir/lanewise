"""Creates drivers and vehicles from the names on existing shipments and links them.

Used by the t0006 migration (companies that had shipments before drivers existed) and by the
demo seed. Works on a synchronous connection and is idempotent. The tables are declared here
with only the columns it touches, typed, so ids are stored the same way as the ORM stores them
(and later migrations can add columns without breaking this one).
"""

import re
import uuid
from datetime import UTC, datetime

import sqlalchemy as sa
from sqlalchemy import Connection

_dt = sa.DateTime(timezone=True)
vehicles_t = sa.table(
    "vehicles",
    sa.column("id", sa.Uuid),
    sa.column("tenant_id", sa.Uuid),
    sa.column("code", sa.String),
    sa.column("kind", sa.String),
    sa.column("make", sa.String),
    sa.column("model", sa.String),
    sa.column("plate", sa.String),
    sa.column("vin", sa.String),
    sa.column("status", sa.String),
    sa.column("odometer_mi", sa.Integer),
    sa.column("home_base", sa.String),
    sa.column("notes", sa.Text),
    sa.column("is_active", sa.Boolean),
    sa.column("created_at", _dt),
    sa.column("updated_at", _dt),
)
drivers_t = sa.table(
    "drivers",
    sa.column("id", sa.Uuid),
    sa.column("tenant_id", sa.Uuid),
    sa.column("code", sa.String),
    sa.column("name", sa.String),
    sa.column("phone", sa.String),
    sa.column("email", sa.String),
    sa.column("home_base", sa.String),
    sa.column("license_class", sa.String),
    sa.column("duty_status", sa.String),
    sa.column("vehicle_id", sa.Uuid),
    sa.column("notes", sa.Text),
    sa.column("is_active", sa.Boolean),
    sa.column("created_at", _dt),
    sa.column("updated_at", _dt),
)
shipments_t = sa.table(
    "shipments",
    sa.column("id", sa.Uuid),
    sa.column("tenant_id", sa.Uuid),
    sa.column("driver_name", sa.String),
    sa.column("vehicle_label", sa.String),
    sa.column("driver_id", sa.Uuid),
    sa.column("vehicle_id", sa.Uuid),
    sa.column("created_at", _dt),
)


def _vehicle_parts(label: str) -> tuple[str, str]:
    """'V-184 · Day cab' -> ('V-184', 'Day cab')."""
    code, _, kind = label.partition("·")
    return code.strip()[:20], kind.strip()[:60]


def backfill_fleet(conn: Connection) -> tuple[int, int]:
    """Returns (drivers created, vehicles created)."""
    now = datetime.now(UTC)
    vehicles = {
        (r.tenant_id, r.code): r.id
        for r in conn.execute(sa.select(vehicles_t.c.tenant_id, vehicles_t.c.code, vehicles_t.c.id))
    }
    drivers = {
        (r.tenant_id, r.name): r.id
        for r in conn.execute(sa.select(drivers_t.c.tenant_id, drivers_t.c.name, drivers_t.c.id))
    }
    next_code: dict[uuid.UUID, int] = {}
    for r in conn.execute(sa.select(drivers_t.c.tenant_id, drivers_t.c.code)):
        m = re.search(r"(\d+)$", r.code or "")
        next_code[r.tenant_id] = max(next_code.get(r.tenant_id, 2000), int(m.group(1)) if m else 0)

    created_drivers = created_vehicles = 0
    latest_vehicle: dict[uuid.UUID, uuid.UUID] = {}
    rows = conn.execute(
        sa.select(
            shipments_t.c.id,
            shipments_t.c.tenant_id,
            shipments_t.c.driver_name,
            shipments_t.c.vehicle_label,
            shipments_t.c.driver_id,
            shipments_t.c.vehicle_id,
        )
        .where((shipments_t.c.driver_name != "") | (shipments_t.c.vehicle_label != ""))
        .order_by(shipments_t.c.created_at)
    ).all()
    for s in rows:
        vehicle_id = s.vehicle_id
        if s.vehicle_label and vehicle_id is None:
            code, kind = _vehicle_parts(s.vehicle_label)
            vehicle_id = vehicles.get((s.tenant_id, code))
            if vehicle_id is None:
                vehicle_id = uuid.uuid4()
                conn.execute(
                    vehicles_t.insert().values(
                        id=vehicle_id,
                        tenant_id=s.tenant_id,
                        code=code,
                        kind=kind,
                        make="",
                        model="",
                        plate="",
                        vin="",
                        status="in_service",
                        odometer_mi=0,
                        home_base="",
                        notes="",
                        is_active=True,
                        created_at=now,
                        updated_at=now,
                    )
                )
                vehicles[(s.tenant_id, code)] = vehicle_id
                created_vehicles += 1
        driver_id = s.driver_id
        if s.driver_name and driver_id is None:
            driver_id = drivers.get((s.tenant_id, s.driver_name))
            if driver_id is None:
                next_code[s.tenant_id] = next_code.get(s.tenant_id, 2000) + 1
                driver_id = uuid.uuid4()
                conn.execute(
                    drivers_t.insert().values(
                        id=driver_id,
                        tenant_id=s.tenant_id,
                        code=f"DRV-{next_code[s.tenant_id]}",
                        name=s.driver_name,
                        phone="",
                        email="",
                        home_base="",
                        license_class="",
                        duty_status="on_duty",
                        notes="",
                        is_active=True,
                        created_at=now,
                        updated_at=now,
                    )
                )
                drivers[(s.tenant_id, s.driver_name)] = driver_id
                created_drivers += 1
        if (driver_id, vehicle_id) != (s.driver_id, s.vehicle_id):
            conn.execute(
                shipments_t.update()
                .where(shipments_t.c.id == s.id)
                .values(driver_id=driver_id, vehicle_id=vehicle_id)
            )
        if driver_id and vehicle_id:
            latest_vehicle[driver_id] = vehicle_id
    for driver_id, vehicle_id in latest_vehicle.items():
        conn.execute(
            drivers_t.update()
            .where(drivers_t.c.id == driver_id, drivers_t.c.vehicle_id.is_(None))
            .values(vehicle_id=vehicle_id)
        )
    return created_drivers, created_vehicles
