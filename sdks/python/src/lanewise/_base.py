"""Small helpers shared by the generated resources."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from urllib.parse import quote

if TYPE_CHECKING:
    from ._client import Lanewise


class NotGiven:
    """Marks an optional argument the caller left out, so it isn't sent at all
    (which differs from sending null)."""

    def __bool__(self) -> bool:
        return False

    def __repr__(self) -> str:
        return "NOT_GIVEN"


NOT_GIVEN = NotGiven()


def body(values: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in values.items() if v is not NOT_GIVEN}


def query(values: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for k, v in values.items():
        if v is NOT_GIVEN or v is None:
            continue
        out[k] = ("true" if v else "false") if isinstance(v, bool) else v
    return out


def path(value: object) -> str:
    return quote(str(value), safe="")


class Resource:
    def __init__(self, client: Lanewise) -> None:
        self._client = client
