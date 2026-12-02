"""Demo vehicle photos: placeholder pictures (see demo_assets/trucks/README.md) attached to the
demo trucks of the same make and model, exactly as an uploaded photo would be. Box trucks, vans
and models without a picture keep the drawing."""

import uuid
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.storage import get_storage
from app.modules.fleet.models import Vehicle

ASSETS = Path(__file__).parent / "demo_assets" / "trucks"
# Demo vehicle code -> picture of that make and model.
PHOTOS = {
    "V-204": "truck-peterbilt.webp",  # Peterbilt 389
    "V-162": "truck-kenworth-t680.webp",  # Kenworth T680
    "V-212": "truck-highway.webp",  # Volvo VNL
    "V-077": "truck-cascadia-reefer.webp",  # Freightliner Cascadia, reefer
    "V-231": "truck-day-cab-fleet.webp",  # Freightliner Cascadia
}


async def seed_vehicle_photos(session: AsyncSession, tenant_id: uuid.UUID) -> int:
    storage = get_storage()
    n = 0
    for v in await session.scalars(select(Vehicle).where(Vehicle.tenant_id == tenant_id)):
        name = PHOTOS.get(v.code)
        if not name or not (ASSETS / name).exists():
            continue
        key = f"{tenant_id}/vehicles/{v.id}/{uuid.uuid4().hex}"
        await storage.put(key, (ASSETS / name).read_bytes(), "image/webp")
        v.photo_key, v.photo_type = key, "image/webp"
        n += 1
    await session.commit()
    print(f"attached {n} vehicle photos")
    return n
