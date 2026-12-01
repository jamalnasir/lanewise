from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, field_validator

from app.core.tenancy import TenantContext, get_tenant
from app.modules.routing import service

router = APIRouter(prefix="/v1/routes", tags=["routing"])


class RoutesIn(BaseModel):
    paths: list[list[tuple[float, float]]] = Field(
        min_length=1,
        max_length=50,
        description="Each path: 2 to 50 [lng, lat] waypoints, driven in order",
    )

    @field_validator("paths")
    @classmethod
    def _valid(cls, paths: list[list[tuple[float, float]]]) -> list[list[tuple[float, float]]]:
        for path in paths:
            if not 2 <= len(path) <= service.MAX_WAYPOINTS:
                raise ValueError("Each path needs 2 to 50 waypoints")
            for lng, lat in path:
                if not (-180 <= lng <= 180 and -90 <= lat <= 90):
                    raise ValueError("Waypoints are [longitude, latitude]")
        return paths


class RouteOut(BaseModel):
    coords: list[list[float]]
    distance_m: float
    duration_s: float


class RoutesOut(BaseModel):
    routes: list[RouteOut | None] = Field(
        description="One per path, in order; null when no road route was found (draw a "
        "straight line)"
    )
    enabled: bool


@router.post("", response_model=RoutesOut)
async def routes(body: RoutesIn, tenant: TenantContext = Depends(get_tenant)):
    """Road geometry, distance and drive time through each path's waypoints."""
    found = await service.route_paths(body.paths)
    return RoutesOut(
        routes=[RouteOut(**r.__dict__) if r else None for r in found],
        enabled=bool(service.get_settings().routing_url),
    )
