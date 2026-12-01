from app.modules.carrier_gateway.adapters.mock import default_mock_carriers
from app.modules.carrier_gateway.base import CarrierAdapter


class CarrierRegistry:
    def __init__(self, adapters: list[CarrierAdapter]):
        self._adapters = {a.code: a for a in adapters}

    def all(self) -> list[CarrierAdapter]:
        return list(self._adapters.values())

    def get(self, code: str) -> CarrierAdapter:
        return self._adapters[code]


_registry = CarrierRegistry(default_mock_carriers())


def get_registry() -> CarrierRegistry:
    """FastAPI dependency; override in tests or swap for tenant-specific carrier accounts."""
    return _registry
