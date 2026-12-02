"""Loading shipping rules and describing them in words (shared by the API and shipment rates)."""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.carrier_gateway.adapters import dhl, fedex, ups, usps
from app.modules.carrier_gateway.adapters.mock import default_mock_carriers
from app.modules.crm.models import Customer
from app.modules.shipping_rules import engine
from app.modules.shipping_rules.models import ShippingRule

REAL_CARRIERS: dict[str, tuple[str, dict[str, str]]] = {
    "ups": ("UPS", ups.SERVICES),
    "fedex": ("FedEx", fedex.SERVICES),
    "usps": ("USPS", usps.SERVICES),
    "dhl": ("DHL Express", dhl.SERVICES),
}


async def list_rules(session: AsyncSession, t: uuid.UUID) -> list[ShippingRule]:
    return list(
        await session.scalars(
            select(ShippingRule)
            .where(ShippingRule.tenant_id == t)
            .order_by(ShippingRule.position, ShippingRule.created_at)
        )
    )


async def customer_names(session: AsyncSession, t: uuid.UUID, rules) -> dict[str, str]:
    """Names of the customers the rules' conditions mention, for describing them."""
    ids: list[uuid.UUID] = []
    for r in rules:
        for c in r.conditions or []:
            if c.get("field") != "customer_id":
                continue
            values = c.get("value") if isinstance(c.get("value"), list) else [c.get("value")]
            for v in values:
                try:
                    ids.append(uuid.UUID(str(v)))
                except ValueError:
                    continue
    if not ids:
        return {}
    rows = await session.execute(
        select(Customer.id, Customer.name).where(Customer.tenant_id == t, Customer.id.in_(ids))
    )
    return {str(i): n for i, n in rows.all()}


def carrier_names() -> dict[str, str]:
    """Display names by carrier code: the real carriers and the built-in test carriers."""
    names = {code: name for code, (name, _) in REAL_CARRIERS.items()}
    names.update({m.code: m.name.removesuffix(" (test)") for m in default_mock_carriers()})
    return names


def service_name(carrier: str, code: str) -> str:
    real = REAL_CARRIERS.get(carrier)
    return real[1].get(code, code) if real else code


def summary(r: ShippingRule, names: dict[str, str]) -> str:
    """'When Weight at least 150 lb and … → pick the cheapest quote from UPS'."""
    when = " and ".join(engine.describe_condition(c, names) for c in r.conditions or [])
    action = dict(r.action or {})
    if action.get("select") == "service":
        action["service_name"] = service_name(
            action.get("carrier", ""), action.get("service_code", "")
        )
    then = engine.describe_action(action, carrier_names())
    return f"{'When ' + when if when else 'Every shipment'} → {then}"
