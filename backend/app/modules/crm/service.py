import uuid
from dataclasses import dataclass
from datetime import date

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import NotFound
from app.core.outbox import record_event
from app.modules.crm.models import (
    Contact,
    ContactRole,
    Customer,
    CustomerContract,
    CustomerLocation,
    CustomerStatus,
)
from app.modules.crm.schemas import (
    ContactIn,
    CustomerContactPatch,
    CustomerContractIn,
    CustomerCounts,
    CustomerIn,
    CustomerLocationIn,
    CustomerPatch,
)
from app.modules.shipments.queries import CustomerShipmentStats, stats_by_customer

RENEWAL_WARNING_DAYS = 60


# ---------- Derived values ----------


def locations_summary(customer: Customer) -> str:
    """ "N locations · City, City" from the customer's locations; the stored text otherwise."""
    if not customer.locations:
        return customer.locations_summary
    n = len(customer.locations)
    cities: list[str] = []
    for loc in customer.locations:
        if loc.city and loc.city not in cities:
            cities.append(loc.city)
    label = f"{n} location{'s' if n != 1 else ''}"
    if cities:
        more = f" +{len(cities) - 3}" if len(cities) > 3 else ""
        label += " · " + ", ".join(cities[:3]) + more
    return label


def renews_in_days(contract: CustomerContract, today: date) -> int | None:
    if contract.renews_on is None:
        return None
    days = (contract.renews_on - today).days
    return days if days <= RENEWAL_WARNING_DAYS else None


def primary_contact(customer: Customer) -> Contact | None:
    return next((c for c in customer.contacts if c.is_primary), None) or (
        customer.contacts[0] if customer.contacts else None
    )


def _make_primary(customer: Customer, chosen: Contact | None) -> None:
    """Exactly one primary contact whenever there are contacts; its role is "primary"."""
    contacts = customer.contacts
    if not contacts:
        return
    primary = chosen if chosen in contacts else None
    if primary is None:
        primary = next((c for c in contacts if c.is_primary), None) or next(
            (c for c in contacts if c.role == ContactRole.PRIMARY), contacts[0]
        )
    for c in contacts:
        c.is_primary = c is primary
        if c is primary:
            c.role = ContactRole.PRIMARY
        elif c.role == ContactRole.PRIMARY:
            c.role = ContactRole.OTHER


def _contact(tenant_id: uuid.UUID, data: ContactIn) -> Contact:
    role = data.role or (ContactRole.PRIMARY if data.is_primary else ContactRole.OTHER)
    return Contact(
        tenant_id=tenant_id,
        name=data.name.strip(),
        title=data.title.strip(),
        email=data.email.strip(),
        phone=data.phone.strip(),
        is_primary=data.is_primary or role == ContactRole.PRIMARY,
        role=role,
    )


# ---------- Customers ----------


@dataclass
class CustomerList:
    rows: list[Customer]
    total: int
    counts: CustomerCounts
    stats: dict[uuid.UUID, CustomerShipmentStats]


def _search(stmt, q: str):
    like = f"%{q.lower()}%"
    contact_match = select(Contact.customer_id).where(func.lower(Contact.name).like(like))
    return stmt.where(
        or_(
            func.lower(Customer.name).like(like),
            func.lower(Customer.legal_name).like(like),
            Customer.id.in_(contact_match),
        )
    )


async def list_customers(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    *,
    q: str = "",
    status: CustomerStatus | None = None,
    sort: str = "name",
    descending: bool = False,
    limit: int = 25,
    offset: int = 0,
) -> CustomerList:
    base = select(Customer.id, Customer.name, Customer.health_score, Customer.status).where(
        Customer.tenant_id == tenant_id
    )
    if q:
        base = _search(base, q)
    rows = (await session.execute(base)).all()
    counts = CustomerCounts(all=len(rows))
    for r in rows:
        setattr(counts, r.status, getattr(counts, r.status, 0) + 1)
    if status:
        rows = [r for r in rows if r.status == status]
    stats = await stats_by_customer(session, tenant_id, [r.id for r in rows])

    def rate(r) -> float | None:
        s = stats.get(r.id)
        return s.on_time_rate if s else None

    if sort == "on_time":  # accounts without deliveries go last either way
        have = sorted(
            (r for r in rows if rate(r) is not None),
            key=lambda r: (rate(r), r.name.lower()),
            reverse=descending,
        )
        rows = have + sorted((r for r in rows if rate(r) is None), key=lambda r: r.name.lower())
    elif sort == "active":
        rows.sort(
            key=lambda r: (stats[r.id].active if r.id in stats else 0, r.name.lower()),
            reverse=descending,
        )
    elif sort == "health":
        rows.sort(key=lambda r: (r.health_score, r.name.lower()), reverse=descending)
    else:
        rows.sort(key=lambda r: r.name.lower(), reverse=descending)
    page_ids = [r.id for r in rows[offset : offset + limit]]
    found = {
        c.id: c for c in await session.scalars(select(Customer).where(Customer.id.in_(page_ids)))
    }
    return CustomerList(
        rows=[found[i] for i in page_ids if i in found],
        total=len(rows),
        counts=counts,
        stats=stats,
    )


async def get_customer(session: AsyncSession, tenant_id: uuid.UUID, customer_id: uuid.UUID):
    customer = await session.scalar(
        select(Customer).where(Customer.tenant_id == tenant_id, Customer.id == customer_id)
    )
    if customer is None:
        raise NotFound(f"customer {customer_id} not found")
    return customer


async def create_customer(
    session: AsyncSession, tenant_id: uuid.UUID, data: CustomerIn, owner_name: str = ""
):
    fields = data.model_dump(exclude={"contacts", "locations"})
    if data.account_owner_id:
        fields["account_owner"] = owner_name
    customer = Customer(tenant_id=tenant_id, **fields)
    customer.contacts = [_contact(tenant_id, c) for c in data.contacts]
    customer.locations = [
        CustomerLocation(tenant_id=tenant_id, **loc.model_dump()) for loc in data.locations
    ]
    customer.contracts = []
    _make_primary(customer, None)
    session.add(customer)
    await session.flush()
    record_event(session, tenant_id, "customer.created", str(customer.id), {"name": customer.name})
    await session.commit()
    return customer


async def update_customer(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    customer: Customer,
    data: CustomerPatch,
    owner_name: str | None = None,
) -> Customer:
    changes = data.model_dump(exclude_unset=True)
    if "account_owner_id" in changes:
        customer.account_owner = (owner_name or "") if changes["account_owner_id"] else ""
    for field, value in changes.items():
        if value is None and field not in ("credit_limit", "customer_since", "account_owner_id"):
            continue  # null means "leave as is" for required fields
        if isinstance(value, str):
            value = value.strip()
        setattr(customer, field, value)
    record_event(
        session, tenant_id, "customer.updated", str(customer.id), {"fields": sorted(changes)}
    )
    await session.commit()
    return customer


# ---------- Contacts ----------


async def add_contact(
    session: AsyncSession, tenant_id: uuid.UUID, customer: Customer, data: ContactIn
) -> Contact:
    contact = _contact(tenant_id, data)
    customer.contacts.append(contact)
    _make_primary(customer, contact if contact.is_primary else None)
    await session.flush()
    record_event(
        session, tenant_id, "customer.contact_added", str(customer.id), {"contact": contact.name}
    )
    await session.commit()
    return contact


def _find(items, item_id: uuid.UUID, what: str):
    found = next((x for x in items if x.id == item_id), None)
    if found is None:
        raise NotFound(f"{what} {item_id} not found")
    return found


async def update_contact(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    customer: Customer,
    contact_id: uuid.UUID,
    data: CustomerContactPatch,
) -> Contact:
    contact = _find(customer.contacts, contact_id, "contact")
    changes = data.model_dump(exclude_unset=True, exclude={"is_primary", "role"})
    for field, value in changes.items():
        if value is not None:
            setattr(contact, field, value.strip())
    promote = data.is_primary is True or data.role == ContactRole.PRIMARY
    demote = contact.is_primary and (
        data.is_primary is False or (data.role is not None and data.role != ContactRole.PRIMARY)
    )
    if data.role is not None:
        contact.role = data.role
    others = [c for c in customer.contacts if c is not contact]
    if promote:
        _make_primary(customer, contact)
    elif demote and others:
        contact.is_primary = False
        _make_primary(customer, others[0])
    elif demote:  # the only contact stays the primary one
        _make_primary(customer, contact)
    else:
        _make_primary(customer, None)
    record_event(session, tenant_id, "customer.contact_updated", str(customer.id), {})
    await session.commit()
    return contact


async def delete_contact(
    session: AsyncSession, tenant_id: uuid.UUID, customer: Customer, contact_id: uuid.UUID
) -> None:
    contact = _find(customer.contacts, contact_id, "contact")
    customer.contacts.remove(contact)
    await session.delete(contact)
    _make_primary(customer, None)
    record_event(
        session, tenant_id, "customer.contact_removed", str(customer.id), {"contact": contact.name}
    )
    await session.commit()


# ---------- Locations ----------


async def add_location(
    session: AsyncSession, tenant_id: uuid.UUID, customer: Customer, data: CustomerLocationIn
) -> CustomerLocation:
    loc = CustomerLocation(tenant_id=tenant_id, customer_id=customer.id, **data.model_dump())
    customer.locations.append(loc)
    await session.flush()
    record_event(
        session, tenant_id, "customer.location_added", str(customer.id), {"location": loc.name}
    )
    await session.commit()
    return loc


async def update_location(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    customer: Customer,
    location_id: uuid.UUID,
    data: CustomerLocationIn,
) -> CustomerLocation:
    loc = _find(customer.locations, location_id, "location")
    for field, value in data.model_dump().items():
        setattr(loc, field, value)
    record_event(session, tenant_id, "customer.location_updated", str(customer.id), {})
    await session.commit()
    return loc


async def delete_location(
    session: AsyncSession, tenant_id: uuid.UUID, customer: Customer, location_id: uuid.UUID
) -> None:
    loc = _find(customer.locations, location_id, "location")
    customer.locations.remove(loc)
    await session.delete(loc)
    record_event(
        session, tenant_id, "customer.location_removed", str(customer.id), {"location": loc.name}
    )
    await session.commit()


# ---------- Contracts ----------


async def add_contract(
    session: AsyncSession, tenant_id: uuid.UUID, customer: Customer, data: CustomerContractIn
) -> CustomerContract:
    contract = CustomerContract(tenant_id=tenant_id, customer_id=customer.id, **data.model_dump())
    customer.contracts.append(contract)
    await session.flush()
    record_event(
        session, tenant_id, "customer.contract_added", str(customer.id), {"contract": data.name}
    )
    await session.commit()
    return contract


async def update_contract(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    customer: Customer,
    contract_id: uuid.UUID,
    data: CustomerContractIn,
) -> CustomerContract:
    contract = _find(customer.contracts, contract_id, "contract")
    for field, value in data.model_dump().items():
        setattr(contract, field, value)
    record_event(session, tenant_id, "customer.contract_updated", str(customer.id), {})
    await session.commit()
    return contract


async def delete_contract(
    session: AsyncSession, tenant_id: uuid.UUID, customer: Customer, contract_id: uuid.UUID
) -> None:
    contract = _find(customer.contracts, contract_id, "contract")
    customer.contracts.remove(contract)
    await session.delete(contract)
    record_event(
        session,
        tenant_id,
        "customer.contract_removed",
        str(customer.id),
        {"contract": contract.name},
    )
    await session.commit()
