"use client";

import clsx from "clsx";
import { useState } from "react";

const COLORS = ["#111113", "#6c3bff", "#c4f03a", "#909097", "#d6d6d2"];
const SIZE = 120;
const R = 60;
const r = 41;

function arc(a0: number, a1: number) {
  // Angles in turns, 0 at 12 o'clock, clockwise.
  const p = (a: number, rad: number) => [R + rad * Math.sin(a * 2 * Math.PI), R - rad * Math.cos(a * 2 * Math.PI)] as const;
  const large = a1 - a0 > 0.5 ? 1 : 0;
  const [x0, y0] = p(a0, R);
  const [x1, y1] = p(a1, R);
  const [x2, y2] = p(a1, r);
  const [x3, y3] = p(a0, r);
  return `M${x0},${y0} A${R},${R} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${r},${r} 0 ${large} 0 ${x3},${y3} Z`;
}

/** Donut of a few categories with a legend; hovering a legend row highlights its slice. */
export function MixDonut({ items }: { items: { label: string; value: number; short?: string }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const total = items.reduce((n, i) => n + i.value, 0);
  const top = items.reduce((best, it, i) => (it.value > (items[best]?.value ?? -1) ? i : best), 0);
  const focus = hover ?? top;
  const gap = items.filter((i) => i.value > 0).length > 1 ? 0.006 : 0;
  const shares = items.map((it) => (total ? it.value / total : 0));
  const slices = shares.map((share, i) => {
    const at = shares.slice(0, i).reduce((n, s) => n + s, 0);
    return { i, a0: at + gap, a1: at + share - gap, share };
  });

  return (
    <div className="flex w-full items-center gap-3">
      <div className="relative shrink-0" style={{ width: SIZE, height: SIZE }}>
        <svg width={SIZE} height={SIZE} role="img" aria-label={items.map((i) => `${i.label} ${i.value}`).join(", ")}>
          {total === 0 && <circle cx={R} cy={R} r={(R + r) / 2} fill="none" stroke="#e9e9e6" strokeWidth={R - r} />}
          {slices.map((s) =>
            s.share >= 0.999 ? (
              <circle key={s.i} cx={R} cy={R} r={(R + r) / 2} fill="none" stroke={COLORS[s.i % COLORS.length]} strokeWidth={R - r} />
            ) : s.share > 0 ? (
              <path
                key={s.i}
                d={arc(s.a0, Math.max(s.a0 + 0.001, s.a1))}
                fill={COLORS[s.i % COLORS.length]}
                opacity={hover === null || hover === s.i ? 1 : 0.35}
                className="transition-opacity"
              >
                <title>{`${items[s.i]!.label}: ${items[s.i]!.value} (${Math.round(s.share * 100)}%)`}</title>
              </path>
            ) : null,
          )}
        </svg>
        {total > 0 && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
            <span className="num text-[24px] leading-7 font-semibold tracking-[-0.02em]">{Math.round((items[focus]!.value / total) * 100)}%</span>
            <span className="max-w-[76px] text-[11px] leading-[13px] text-muted">{items[focus]!.short ?? items[focus]!.label}</span>
          </div>
        )}
      </div>
      <ul className="min-w-0 flex-1 space-y-0.5" onMouseLeave={() => setHover(null)}>
        {items.map((it, i) => (
          <li key={it.label}>
            <button
              type="button"
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              className={clsx("-mx-2 flex h-6 w-[calc(100%+16px)] items-center gap-2 rounded-[8px] px-2 text-[12px] transition-colors", focus === i && "bg-white")}
            >
              <span className="size-2 shrink-0 rounded-[2px]" style={{ background: COLORS[i % COLORS.length] }} />
              <span className={clsx("min-w-0 flex-1 truncate text-left", focus === i ? "text-ink" : "text-muted")}>{it.label}</span>
              <span className="num font-medium">{it.value}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
