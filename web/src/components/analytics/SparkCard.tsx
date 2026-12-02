"use client";

import clsx from "clsx";

import { useWidth } from "@/components/analytics/useWidth";

const H = 32;

/** Small metric card: eyebrow, number, a coloured note and a sparkline of daily values
 *  (null days are skipped). Without a series it shows the note only. */
export function SparkCard({
  label,
  value,
  note,
  tone = "muted",
  points,
  pointLabel,
}: {
  label: string;
  value: string;
  note: string;
  tone?: "good" | "bad" | "muted";
  points?: (number | null)[];
  pointLabel?: string;
}) {
  const [ref, W] = useWidth<HTMLDivElement>(240);
  const pts = (points ?? []).flatMap((v, i) => (v === null ? [] : [{ i, v }]));
  const lo = Math.min(...pts.map((p) => p.v));
  const hi = Math.max(...pts.map((p) => p.v));
  const n = Math.max(1, (points?.length ?? 1) - 1);
  const x = (i: number) => 3 + (i / n) * (W - 6);
  const y = (v: number) => 4 + (hi === lo ? 0.5 : 1 - (v - lo) / (hi - lo)) * (H - 8);
  const d = pts.map((p, k) => `${k ? "L" : "M"}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const last = pts[pts.length - 1];

  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-[20px] bg-panel p-4">
      <p className="eyebrow truncate">{label}</p>
      <p className="flex min-w-0 items-baseline gap-2">
        <span className="num text-[24px] leading-7 tracking-[-0.03em] whitespace-nowrap">{value}</span>
        <span className={clsx("truncate text-[12px]", tone === "good" ? "text-[#0e7a42]" : tone === "bad" ? "text-bad" : "text-muted")} title={note}>
          {note}
        </span>
      </p>
      <div ref={ref} className="relative h-8 w-full">
        {pts.length > 1 && (
          <svg width={W} height={H} className="absolute top-0 left-0 block overflow-visible" role="img" aria-label={pointLabel ?? label}>
            <path d={d} fill="none" stroke="#111113" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
            {last && <circle cx={x(last.i)} cy={y(last.v)} r="3" fill="#fff" stroke="#111113" strokeWidth="2" />}
          </svg>
        )}
      </div>
    </section>
  );
}
