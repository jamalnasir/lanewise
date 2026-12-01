import { DEST, ROUTE_PATH, STROKE, TILE_RADIUS } from "./glyph";

const LIME = "#d4f56b";

/** The Lanewise route glyph: a W-shaped multi-stop lane ending at a lime destination. */
export function LanewiseGlyph({ size = 24, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={(size * 34) / 48} viewBox="8 14 48 34" fill="none" aria-hidden>
      <path d={ROUTE_PATH} stroke={color} strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={DEST.cx} cy={DEST.cy} r={DEST.r} fill={LIME} />
    </svg>
  );
}

/** App-icon tile: white glyph on an ink rounded square. */
export function LanewiseMark({ size = 48, title = "Lanewise" }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label={title}>
      <rect width="64" height="64" rx={TILE_RADIUS} fill="#0e0e12" />
      <path d={ROUTE_PATH} fill="none" stroke="#fff" strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={DEST.cx} cy={DEST.cy} r={DEST.r} fill={LIME} />
    </svg>
  );
}
