"use client";

import { useState } from "react";

import { useTimeZone } from "@/components/TimeZone";
import { fmtDateWith } from "@/lib/format";

/** 30-day on-time line with a dashed target line and a hover tooltip. Pure SVG. */
export function OnTimeChart({ series, target = 95, start }: { series: number[]; target?: number; start: Date }) {
  const tz = useTimeZone();
  const [hover, setHover] = useState<number | null>(null);
  const W = 820;
  const H = 230;
  const pad = { l: 52, r: 12, t: 12, b: 34 };
  // Scale to the data (and the target line), in whole percent.
  const min = Math.max(0, Math.floor(Math.min(...series, target) - 1.5));
  const max = Math.min(100, Math.ceil(Math.max(...series, target) + 0.5));
  const x = (i: number) => pad.l + (i / (series.length - 1)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - min) / (max - min)) * (H - pad.t - pad.b);

  // Smooth path through points (Catmull-Rom to Bezier).
  const pts = series.map((v, i) => [x(i), y(v)] as const);
  let d = `M${pts[0]![0]},${pts[0]![1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[i + 2] ?? p2;
    d += ` C${p1[0] + (p2[0] - p0[0]) / 6},${p1[1] + (p2[1] - p0[1]) / 6} ${p2[0] - (p3[0] - p1[0]) / 6},${p2[1] - (p3[1] - p1[1]) / 6} ${p2[0]},${p2[1]}`;
  }
  const area = `${d} L${x(series.length - 1)},${H - pad.b} L${x(0)},${H - pad.b} Z`;
  const day = (i: number) => new Date(start.getTime() + i * 86400000);
  const fmt = (dt: Date) => fmtDateWith(dt, tz, { month: "short", day: "numeric" });
  const fmtLong = (dt: Date) => fmtDateWith(dt, tz, { weekday: "short", month: "short", day: "numeric" });

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={`On-time delivery, last ${series.length} days`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          const i = Math.round(((px - pad.l) / (W - pad.l - pad.r)) * (series.length - 1));
          setHover(Math.max(0, Math.min(series.length - 1, i)));
        }}
      >
        <defs>
          <linearGradient id="ot-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#0e0e12" stopOpacity="0.09" />
            <stop offset="1" stopColor="#0e0e12" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[min, Math.round((min + max) / 2), max].map((v) => (
          <g key={v}>
            <text x={pad.l - 14} y={y(v) + 4} textAnchor="end" className="fill-muted text-[13px]">
              {v}%
            </text>
            <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="#efeff2" />
          </g>
        ))}
        <path d={area} fill="url(#ot-fill)" />
        <line x1={pad.l} x2={W - pad.r} y1={y(target)} y2={y(target)} stroke="#16a34a" strokeDasharray="5 5" strokeWidth="1.4" />
        <text x={pad.l + 8} y={y(target) + 18} className="fill-ok text-[13px] font-medium">
          Target {target}%
        </text>
        <path d={d} fill="none" stroke="#0e0e12" strokeWidth="2" />
        <line x1={pad.l} x2={pad.l} y1={pad.t} y2={H - pad.b} stroke="#0e0e12" strokeWidth="1.2" />
        <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} stroke="#0e0e12" strokeWidth="1.2" />
        {[...new Set([0, Math.round((series.length - 1) / 4), Math.round((series.length - 1) / 2), Math.round(((series.length - 1) * 3) / 4), series.length - 1])].map((i) => (
          <text key={i} x={x(i)} y={H - 8} textAnchor="middle" className="fill-muted text-[13px]">
            {fmt(day(i))}
          </text>
        ))}
        {hover !== null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} stroke="#c9c9d0" />
            <circle cx={x(hover)} cy={y(series[hover]!)} r="7" fill="#fff" stroke="#0e0e12" strokeWidth="2.5" />
          </g>
        )}
      </svg>
      {hover !== null && (
        <div
          className="pointer-events-none absolute rounded-xl bg-ink px-3.5 py-2.5 text-white shadow-pop"
          style={{
            left: `${(x(hover) / W) * 100}%`,
            top: `${(y(series[hover]!) / H) * 100}%`,
            transform: hover > series.length * 0.6 ? "translate(calc(-100% - 14px), -50%)" : "translate(14px, -50%)",
          }}
        >
          <p className="text-[12.5px] text-white/65">{fmtLong(day(hover))}</p>
          <p className="num mt-0.5 flex items-center gap-6 text-[13.5px]">
            <span className="flex items-center gap-1.5 text-white/75">
              <span className="h-2 w-2 rounded-full bg-white" /> On time
            </span>
            <span className="font-semibold">{series[hover]!.toFixed(1)}%</span>
          </p>
        </div>
      )}
    </div>
  );
}
