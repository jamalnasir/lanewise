"""Uploaded vehicle and driver photos: decoded, turned upright, shrunk and stored as WebP.

Phone photos are often 4000+ px and several MB, and carry EXIF (GPS location, device). Every
upload is re-encoded so what we store and serve is small, upright and carries no metadata:
- the EXIF orientation is applied, then all metadata is dropped (WebP is written without it);
- the image is scaled down to fit `max_side` (never up);
- transparency is kept (cut-out trucks), otherwise it's RGB;
- animated images keep only their first frame.
"""

import io
import warnings

from PIL import Image, ImageOps, UnidentifiedImageError

from app.core.errors import DomainError

VEHICLE_MAX_SIDE = 1600  # the largest box is ~500 px wide; 1600 covers 2x screens and crops
DRIVER_MAX_SIDE = 800  # shown as avatars and small cards
MAX_PIXELS = 60_000_000  # refuse decompression bombs (a 60 MP photo is already huge)
QUALITY = 82


def normalize(data: bytes, max_side: int) -> bytes:
    """Returns the photo as a WebP no larger than `max_side` on its longest side."""
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            img = Image.open(io.BytesIO(data))
            if img.width * img.height > MAX_PIXELS:
                raise DomainError("The photo is too large; use one under 60 megapixels")
            img.seek(0)
            img.load()
    except (
        UnidentifiedImageError,
        OSError,
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
        ValueError,
    ) as exc:
        raise DomainError("The photo couldn't be read as an image") from exc

    img = ImageOps.exif_transpose(img)  # upright, as the camera meant it
    has_alpha = img.mode in ("RGBA", "LA", "PA") or (img.mode == "P" and "transparency" in img.info)
    img = img.convert("RGBA" if has_alpha else "RGB")
    img.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)

    out = io.BytesIO()
    img.save(out, "WEBP", quality=QUALITY, method=4)  # no exif=, so no metadata is written
    return out.getvalue()
