"""Unified tracking taxonomy. Every carrier's raw codes map onto these statuses."""

from enum import StrEnum


class TrackingStatus(StrEnum):
    LABEL_CREATED = "label_created"
    PICKED_UP = "picked_up"
    IN_TRANSIT = "in_transit"
    OUT_FOR_DELIVERY = "out_for_delivery"
    DELIVERED = "delivered"
    EXCEPTION = "exception"
    RETURNED = "returned"
    UNKNOWN = "unknown"


# Per-carrier code maps. Real adapters ship their own map next to the adapter.
CARRIER_CODE_MAPS: dict[str, dict[str, TrackingStatus]] = {
    # UPS activity status.type, plus "OT" (status.code for out for delivery today).
    "ups": {
        "M": TrackingStatus.LABEL_CREATED,
        "MV": TrackingStatus.LABEL_CREATED,
        "P": TrackingStatus.PICKED_UP,
        "I": TrackingStatus.IN_TRANSIT,
        "OT": TrackingStatus.OUT_FOR_DELIVERY,
        "D": TrackingStatus.DELIVERED,
        "X": TrackingStatus.EXCEPTION,
        "RS": TrackingStatus.RETURNED,
    },
    "_default": {
        "LC": TrackingStatus.LABEL_CREATED,
        "PU": TrackingStatus.PICKED_UP,
        "IT": TrackingStatus.IN_TRANSIT,
        "AR": TrackingStatus.IN_TRANSIT,
        "OD": TrackingStatus.OUT_FOR_DELIVERY,
        "DL": TrackingStatus.DELIVERED,
        "EX": TrackingStatus.EXCEPTION,
        "DE": TrackingStatus.EXCEPTION,
        "RS": TrackingStatus.RETURNED,
    },
}


def normalize_status(carrier: str, raw_code: str) -> TrackingStatus:
    code_map = CARRIER_CODE_MAPS.get(carrier, CARRIER_CODE_MAPS["_default"])
    return code_map.get(raw_code.upper(), TrackingStatus.UNKNOWN)
