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
    # FedEx scanEvents[].eventType. Delays and holds stay "in transit"; only real
    # delivery problems count as exceptions.
    "fedex": {
        **dict.fromkeys(["OC", "OX", "EP", "MD"], TrackingStatus.LABEL_CREATED),
        **dict.fromkeys(["PU", "PX", "OF", "AP"], TrackingStatus.PICKED_UP),
        **dict.fromkeys(
            "IT IX AA AC AF AR AX DP EA EO FD LO PF PL PM SF TR DY DD PY CD HA HL HP".split(),
            TrackingStatus.IN_TRANSIT,
        ),
        **dict.fromkeys(["OD", "AD", "ED"], TrackingStatus.OUT_FOR_DELIVERY),
        "DL": TrackingStatus.DELIVERED,
        **dict.fromkeys(["DE", "SE", "CA"], TrackingStatus.EXCEPTION),
        **dict.fromkeys(["RS", "RT"], TrackingStatus.RETURNED),
    },
    # USPS eventCode, plus words the adapter derives from the event text for other codes.
    "usps": {
        **dict.fromkeys(["GX", "MA"], TrackingStatus.LABEL_CREATED),
        **dict.fromkeys(["03", "OA"], TrackingStatus.PICKED_UP),
        "IN_TRANSIT": TrackingStatus.IN_TRANSIT,
        "OF": TrackingStatus.OUT_FOR_DELIVERY,
        "01": TrackingStatus.DELIVERED,
        "EXCEPTION": TrackingStatus.EXCEPTION,
        "RETURNED": TrackingStatus.RETURNED,
    },
    # DHL Express checkpoint typeCode. Customs holds and missed attempts stay "in transit".
    "dhl": {
        "SD": TrackingStatus.LABEL_CREATED,
        "PU": TrackingStatus.PICKED_UP,
        **dict.fromkeys(
            "PL DF AF AR CC CR TR RR TP OH NH CA HP CS MC SA".split(), TrackingStatus.IN_TRANSIT
        ),
        "WC": TrackingStatus.OUT_FOR_DELIVERY,
        "OK": TrackingStatus.DELIVERED,
        **dict.fromkeys(["BA", "RD", "DM"], TrackingStatus.EXCEPTION),
        "RT": TrackingStatus.RETURNED,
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
