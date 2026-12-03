import type { CSSProperties } from "react";

/**
 * A company's brand color on its customer-facing pages (portal, tracking page). The theme's
 * brand tokens are CSS variables, so overriding them on a wrapper recolors every button, link
 * and tint inside it. The API only accepts colors dark enough for white text.
 */
export function brandStyle(color: string | null | undefined): CSSProperties | undefined {
  if (!color || !/^#[0-9a-fA-F]{6}$/.test(color)) return undefined;
  return {
    "--color-brand": color,
    "--color-brand-600": `color-mix(in srgb, ${color} 85%, black)`,
    "--color-brand-50": `color-mix(in srgb, ${color} 7%, white)`,
    "--color-brand-100": `color-mix(in srgb, ${color} 13%, white)`,
    "--color-brand-200": `color-mix(in srgb, ${color} 24%, white)`,
    // "In transit" pills and similar info tints follow the brand too
    "--color-info": color,
    "--color-info-bg": `color-mix(in srgb, ${color} 10%, white)`,
  } as CSSProperties;
}
