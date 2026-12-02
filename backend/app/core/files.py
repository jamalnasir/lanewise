"""Routes that return a file (CSV, PDF, image, Excel) instead of JSON."""

from typing import Any

from fastapi.responses import Response

CSV = "text/csv"
PDF = "application/pdf"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
IMAGES = ("image/jpeg", "image/png", "image/webp")


def file_route(*media_types: str) -> dict[str, Any]:
    """Route options documenting the real content types of a download in the API contract
    (without them FastAPI says application/json, and clients and docs get it wrong)."""
    binary = {"schema": {"type": "string", "format": "binary"}}
    return {
        "response_class": Response,
        "responses": {
            200: {"description": "The file", "content": {m: binary for m in media_types}}
        },
    }
