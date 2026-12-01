"""Build the Lanewise logo files from one source of truth.

  uv run --with fonttools --with uharfbuzz python scripts/brand/build_logo.py

Outputs (all pure vector, no font dependency):
  web/public/brand/lanewise-mark.svg          app-icon tile (ink)
  web/public/brand/lanewise-glyph.svg         route glyph only, no tile (currentColor + lime)
  web/public/brand/lanewise-logo.svg          horizontal lockup, for light backgrounds
  web/public/brand/lanewise-logo-inverse.svg  horizontal lockup, for dark backgrounds
  web/public/brand/lanewise-wordmark.svg      wordmark only
  web/public/brand/lanewise-favicon.svg       bolder small-size variant for 16-32px
  web/src/app/icon.svg                        favicon (Next.js file convention, small variant)
  web/src/components/brand/glyph.ts           path data shared with React
  docs/brand/logo.html                        brand sheet with concepts and usage
"""

from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[2]
FONT = ROOT / "web/node_modules/geist/dist/fonts/geist-sans/Geist-SemiBold.ttf"

INK = "#0e0e12"
VIOLET = "#5b3cf2"
LIME = "#d4f56b"
WHITE = "#ffffff"

# ---------------------------------------------------------------- mark geometry
# 64-unit grid. The route runs through two stops and arrives at a lime destination:
# a "W" for Lanewise, and the shape of a multi-stop lane.
ROUTE = "M14 21 L23 42 L32 27 L41 42 L48.5 25.5"
DEST = (49.5, 22.5, 5.6)  # cx, cy, r  (destination pin)
STROKE = 5.6
TILE_RADIUS = 18

# Alternate concepts kept for the brand sheet.
CONCEPTS = {
    "merge": {
        "title": "Lane merge",
        "note": "Two lanes join into the best one. Says 'optimization', reads less as a letter.",
        "paths": [
            "M13 20 C 25 20, 26 32, 37 32",
            "M13 44 C 25 44, 26 32, 37 32",
            "M37 32 H 43",
        ],
        "dot": (49, 32, 5.6),
    },
    "bend": {
        "title": "Lane bend",
        "note": "An 'L' drawn as a road turning toward its destination. Calm, very legible.",
        "paths": ["M21 13 V 31 Q 21 44 34 44 H 40"],
        "dot": (46.5, 44, 5.6),
    },
}


def glyph_svg(color: str, dest: str = LIME) -> str:
    cx, cy, r = DEST
    return (
        f'<path d="{ROUTE}" fill="none" stroke="{color}" stroke-width="{STROKE}" '
        f'stroke-linecap="round" stroke-linejoin="round"/>'
        f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{dest}"/>'
    )


def tile_svg(bg: str = INK, fg: str = WHITE, size: int = 64) -> str:
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" '
        f'viewBox="0 0 64 64" role="img" aria-label="Lanewise">'
        f'<rect width="64" height="64" rx="{TILE_RADIUS}" fill="{bg}"/>{glyph_svg(fg)}</svg>'
    )


def favicon_svg() -> str:
    """Small-size variant (16-32px): glyph enlarged and the stroke thickened, so the W's
    middle peak stays open in a browser tab. Same shape, different optical weight."""
    cx, cy, r = DEST
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
        f'<rect width="64" height="64" rx="{TILE_RADIUS}" fill="{INK}"/>'
        '<g transform="translate(32 33) scale(1.16) translate(-31.5 -31.5)">'
        f'<path d="{ROUTE}" fill="none" stroke="{WHITE}" stroke-width="7.4" '
        'stroke-linecap="round" stroke-linejoin="round"/>'
        f'<circle cx="{cx}" cy="{cy}" r="{r + 0.8}" fill="{LIME}"/></g></svg>'
    )


def concept_tile(key: str) -> str:
    c = CONCEPTS[key]
    cx, cy, r = c["dot"]
    paths = "".join(
        f'<path d="{d}" fill="none" stroke="{WHITE}" stroke-width="{STROKE}" '
        f'stroke-linecap="round" stroke-linejoin="round"/>'
        for d in c["paths"]
    )
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
        f'<rect width="64" height="64" rx="{TILE_RADIUS}" fill="{INK}"/>{paths}'
        f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{LIME}"/></svg>'
    )


# ---------------------------------------------------------------- wordmark
def wordmark_path(text: str = "lanewise", tracking_em: float = -0.025) -> tuple[str, float, float]:
    """Shape `text` with HarfBuzz, return (svg path d, advance width, ascender) in font units."""
    blob = hb.Blob.from_file_path(str(FONT))
    face = hb.Face(blob)
    font = hb.Font(face)
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    hb.shape(font, buf, {"kern": True, "liga": True})

    tt = TTFont(str(FONT))
    upem = tt["head"].unitsPerEm
    glyph_set = tt.getGlyphSet()
    order = tt.getGlyphOrder()
    track = tracking_em * upem

    pen = SVGPathPen(glyph_set)
    x = 0.0
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions, strict=True):
        name = order[info.codepoint]
        # Flip y (font units are y-up) and place the glyph.
        tp = TransformPen(pen, (1, 0, 0, -1, x + pos.x_offset, -pos.y_offset))
        glyph_set[name].draw(tp)
        x += pos.x_advance + track
    ascender = tt["hhea"].ascent
    return pen.getCommands(), x - track, ascender


def lockup_svg(word_color: str, tile_bg: str, tile_fg: str) -> str:
    d, advance, _ = wordmark_path()
    tt = TTFont(str(FONT))
    upem = tt["head"].unitsPerEm
    l_height = 0.73 * upem  # approx height of "l" in Geist

    tile = 64
    target_l = tile * 0.60  # the "l" stands at 60% of the tile height
    s = target_l / l_height
    gap = tile * 0.30
    baseline = tile / 2 + target_l / 2  # vertically centre the ascender block on the tile
    width = tile + gap + advance * s
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width:.1f} {tile}" '
        f'role="img" aria-label="Lanewise">'
        f'<rect width="64" height="64" rx="{TILE_RADIUS}" fill="{tile_bg}"/>{glyph_svg(tile_fg)}'
        f'<path transform="translate({tile + gap:.2f} {baseline:.2f}) scale({s:.5f})" '
        f'd="{d}" fill="{word_color}"/></svg>'
    )


def wordmark_svg(color: str = INK) -> str:
    d, advance, _ = wordmark_path()
    tt = TTFont(str(FONT))
    upem = tt["head"].unitsPerEm
    asc = 0.75 * upem
    desc = 0.02 * upem
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 {-asc:.0f} {advance:.0f} {asc + desc:.0f}" '
        f'role="img" aria-label="Lanewise"><path d="{d}" fill="{color}"/></svg>'
    )


# ---------------------------------------------------------------- brand sheet
def sheet(lockup: str, lockup_inv: str) -> str:
    concepts = "".join(
        f"""<figure class="concept"><div class="tile">{concept_tile(k)}</div>
        <figcaption><b>{c["title"]}</b><span>{c["note"]}</span></figcaption></figure>"""
        for k, c in CONCEPTS.items()
    )
    sizes = "".join(
        f'<div class="size"><div style="width:{s}px;height:{s}px">{tile_svg(size=s)}</div>'
        f"<span>{s}px</span></div>"
        for s in (16, 24, 32, 48, 64, 128)
    )
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Lanewise · logo</title>
<style>
  body{{margin:0;background:#ececef;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:{INK}}}
  main{{max-width:1120px;margin:40px auto;padding:0 24px}}
  h1{{font-size:40px;font-weight:500;letter-spacing:-.03em;margin:0 0 4px}}
  h2{{font-size:12px;letter-spacing:.09em;text-transform:uppercase;color:#6c6c76;font-weight:600;margin:48px 0 14px}}
  p.lead{{color:#6c6c76;margin:0 0 28px;max-width:720px}}
  .hero{{display:grid;grid-template-columns:1.4fr 1fr;gap:20px}}
  .card{{background:#fff;border-radius:28px;padding:48px;display:flex;align-items:center;justify-content:center;min-height:220px}}
  .card.dark{{background:{INK}}} .card.violet{{background:{VIOLET}}}
  .card svg{{height:64px;width:auto}}
  .hero .card:first-child svg{{height:88px}}
  .tiles{{display:flex;gap:20px;align-items:center}}
  .tiles .card{{flex:1}}
  .tiles .card svg{{height:128px}}
  .concepts{{display:grid;grid-template-columns:repeat(3,1fr);gap:20px}}
  .concept{{margin:0;background:#fff;border-radius:24px;padding:24px;display:flex;gap:18px;align-items:center}}
  .concept .tile svg{{width:72px;height:72px;display:block}}
  .concept figcaption{{display:flex;flex-direction:column;gap:2px;font-size:14px;color:#6c6c76}}
  .concept b{{color:{INK};font-size:15px}}
  .concept.chosen{{outline:2px solid {VIOLET}}}
  .sizes{{display:flex;gap:28px;align-items:flex-end;background:#fff;border-radius:24px;padding:28px}}
  .size{{display:flex;flex-direction:column;align-items:center;gap:8px;color:#6c6c76;font-size:12px}}
  .size svg{{width:100%;height:100%;display:block}}
  .swatches{{display:grid;grid-template-columns:repeat(4,1fr);gap:16px}}
  .sw{{border-radius:20px;height:110px;padding:16px;display:flex;flex-direction:column;justify-content:flex-end;font-size:13px}}
  .rules{{display:grid;grid-template-columns:repeat(3,1fr);gap:20px}}
  .rules div{{background:#fff;border-radius:20px;padding:20px;font-size:14px;color:#34343c}}
  .rules b{{display:block;color:{INK};margin-bottom:4px}}
</style></head><body><main>
<h1>Lanewise</h1>
<p class="lead">The mark is a route through two stops that arrives at a lime destination.
Read as a letter it is a W for Lane<b>w</b>ise; read as a picture it is a multi-stop lane with a delivered pin.
The wordmark is Geist SemiBold, lowercase, tightened 2.5%, converted to outlines.</p>

<h2>Primary lockup</h2>
<div class="hero"><div class="card">{lockup}</div><div class="card dark">{lockup_inv}</div></div>

<h2>App icon</h2>
<div class="tiles">
  <div class="card">{tile_svg()}</div>
  <div class="card violet">{tile_svg(bg=INK)}</div>
  <div class="card dark">{tile_svg(bg=WHITE, fg=INK)}</div>
</div>

<h2>Small sizes</h2>
<div class="sizes">{sizes}</div>

<h2>Concepts considered</h2>
<div class="concepts">
  <figure class="concept chosen"><div class="tile">{tile_svg()}</div><figcaption><b>Waypoint W · chosen</b>
  <span>Initial letter and a multi-stop route in one stroke. Distinct at 16px.</span></figcaption></figure>
  {concepts}
</div>

<h2>Colour</h2>
<div class="swatches">
  <div class="sw" style="background:{INK};color:#fff"><b>Ink</b>{INK}</div>
  <div class="sw" style="background:{VIOLET};color:#fff"><b>Lane violet</b>{VIOLET}</div>
  <div class="sw" style="background:{LIME};color:{INK}"><b>Destination lime</b>{LIME}</div>
  <div class="sw" style="background:#fff;color:{INK}"><b>White</b>#ffffff</div>
</div>

<h2>Usage</h2>
<div class="rules">
  <div><b>Clear space</b>Keep space equal to the destination dot's diameter on every side of the tile.</div>
  <div><b>Minimum size</b>Icon 16px. Lockup 88px wide on screen, 22mm in print.</div>
  <div><b>The lime dot</b>Always lime, on every background. It is the one constant in the mark.</div>
</div>
</main></body></html>"""


def main() -> None:
    out_public = ROOT / "web/public/brand"
    out_public.mkdir(parents=True, exist_ok=True)
    lockup = lockup_svg(INK, INK, WHITE)
    lockup_inv = lockup_svg(WHITE, WHITE, INK)

    files = {
        out_public / "lanewise-mark.svg": tile_svg(),
        out_public / "lanewise-glyph.svg": (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 14 48 34" role="img" '
            f'aria-label="Lanewise">{glyph_svg(INK)}</svg>'
        ),
        out_public / "lanewise-logo.svg": lockup,
        out_public / "lanewise-logo-inverse.svg": lockup_inv,
        out_public / "lanewise-wordmark.svg": wordmark_svg(),
        out_public / "lanewise-favicon.svg": favicon_svg(),
        ROOT / "web/src/app/icon.svg": favicon_svg(),
        ROOT / "docs/brand/logo.html": sheet(lockup, lockup_inv),
    }
    cx, cy, r = DEST
    files[ROOT / "web/src/components/brand/glyph.ts"] = (
        "// Generated by scripts/brand/build_logo.py. Do not edit by hand.\n"
        f'export const ROUTE_PATH = "{ROUTE}";\n'
        f"export const DEST = {{ cx: {cx}, cy: {cy}, r: {r} }};\n"
        f"export const STROKE = {STROKE};\n"
        f"export const TILE_RADIUS = {TILE_RADIUS};\n"
    )
    for path, content in files.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content + ("\n" if not content.endswith("\n") else ""), encoding="utf-8")
        print(f"wrote {path.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
