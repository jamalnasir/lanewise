"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** How far past the truck's outline a dot sits, so it reads as touching the truck. */
const INSET = 8;
/** The least space between a card and any part of the truck. */
const GAP = 12;

/**
 * The featured truck and its callouts. Once the picture has loaded, each callout's leader line
 * is lengthened so its dot lands on the truck itself, on that dot's row, rather than at the
 * edge of the picture's box. It measures the picture's own pixels: transparent pixels (a
 * cut-out) or pixels the colour of the picture's corner (a photo on a plain background) are
 * background. Rows with no truck keep the dot at the edge of the picture.
 *
 * Markup it reads: `[data-truck-slot] img`, each `[data-callout="left"|"right"]` row and its
 * `[data-dot]`.
 */
export function TruckCallouts({ className, children }: { className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = ref.current;
    const img = root?.querySelector<HTMLImageElement>("[data-truck-slot] img");
    if (!root || !img) return;
    let cancelled = false;

    const place = () => {
      const rows = [...root.querySelectorAll<HTMLElement>("[data-callout]")];
      for (const row of rows) row.style.marginLeft = row.style.marginRight = "";
      const box = img.getBoundingClientRect();
      if (!img.naturalWidth || box.width < 2 || box.height < 2) return;

      // Where object-contain actually draws the picture inside its box.
      const scale = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight);
      const w = Math.round(img.naturalWidth * scale);
      const h = Math.round(img.naturalHeight * scale);
      const dx = Math.round((box.width - w) / 2);
      const dy = Math.round((box.height - h) / 2);
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      let px: Uint8ClampedArray;
      try {
        ctx.drawImage(img, 0, 0, w, h);
        px = ctx.getImageData(0, 0, w, h).data;
      } catch {
        return; // a picture we may not read: dots stay at the box edge
      }
      const [br, bg, bb, ba] = [px[0]!, px[1]!, px[2]!, px[3]!];
      const cutout = ba < 40;
      const isTruck = (x: number, y: number) => {
        const i = (y * w + x) * 4;
        if (px[i + 3]! < 40) return false;
        return cutout || Math.abs(px[i]! - br) + Math.abs(px[i + 1]! - bg) + Math.abs(px[i + 2]! - bb) > 48;
      };
      // The truck's solid left and right edges on row y: the first run of SOLID truck pixels
      // from each side, so thin parts (mirror arms, antennas) don't count as the edge.
      const SOLID = 6;
      const solidAt = (x: number, y: number, dir: 1 | -1) => {
        for (let k = 0; k < SOLID; k++) {
          const xx = x + k * dir;
          if (xx < 0 || xx >= w || !isTruck(xx, y)) return false;
        }
        return true;
      };
      const span = (y: number): [number, number] | null => {
        let first = -1;
        let last = -1;
        for (let x = 0; x < w; x++) {
          if (solidAt(x, y, 1)) {
            first = x;
            break;
          }
        }
        for (let x = w - 1; x >= 0; x--) {
          if (solidAt(x, y, -1)) {
            last = x;
            break;
          }
        }
        return first < 0 ? null : [first, last];
      };

      // The truck's outermost pixel (any, not only solid) across rows top..bottom, so a card
      // laid over that band never covers a mirror or a corner of the truck.
      const bandEdge = (top: number, bottom: number, left: boolean): number | null => {
        let edge: number | null = null;
        for (let y = Math.max(0, top); y <= Math.min(h - 1, bottom); y++) {
          if (left) {
            for (let x = 0; x < (edge ?? w); x++) {
              if (isTruck(x, y)) {
                edge = x;
                break;
              }
            }
          } else {
            for (let x = w - 1; x > (edge ?? -1); x--) {
              if (isTruck(x, y)) {
                edge = x;
                break;
              }
            }
          }
        }
        return edge;
      };

      for (const row of rows) {
        const dot = row.querySelector<HTMLElement>("[data-dot]");
        const line = row.querySelector<HTMLElement>("[data-line]");
        const card = row.firstElementChild as HTMLElement | null;
        if (!dot || !card || getComputedStyle(dot).display === "none") continue; // stacked: no leaders
        if (line) line.style.width = "";
        const d = dot.getBoundingClientRect();
        const y = Math.round(d.top + d.height / 2 - box.top - dy);
        const edges = y >= 0 && y < h ? span(y) : null;
        const dotX = d.left + d.width / 2;
        const left = row.dataset.callout === "left";
        const target = box.left + dx + (edges ? (left ? edges[0] + INSET : edges[1] - INSET) : left ? 0 : w);
        if (left) row.style.marginRight = `${-Math.round(target - dotX)}px`;
        else row.style.marginLeft = `${-Math.round(dotX - target)}px`;

        // Keep the card itself off the truck: lengthen its line until it clears.
        const c = card.getBoundingClientRect();
        const edge = bandEdge(Math.floor(c.top - box.top - dy), Math.ceil(c.bottom - box.top - dy), left);
        if (edge == null || !line) continue;
        const clearAt = box.left + dx + edge + (left ? -GAP : GAP);
        const over = left ? c.right - clearAt : clearAt - c.left;
        if (over > 0) line.style.width = `${Math.round(line.getBoundingClientRect().width + over)}px`;
      }
    };

    const observer = new ResizeObserver(() => place());
    const start = () => {
      if (cancelled) return;
      place();
      observer.observe(root);
    };
    // Not img.decode(): it can stay pending while the page is in the background.
    if (img.complete && img.naturalWidth) start();
    else img.addEventListener("load", start, { once: true });
    return () => {
      cancelled = true;
      img.removeEventListener("load", start);
      observer.disconnect();
    };
  }, []);

  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
