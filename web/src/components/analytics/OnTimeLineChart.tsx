"use client";

import { useState } from "react";

import { dayLabel, niceTicks, useWidth } from "@/components/analytics/useWidth";

type Day = { day: string; delivered: number; on_time: number; late: number };

const H = 212;
const PAD = { l: 34, r: 6, t: 8, b: 26 };

/** Daily on-time share as a straight line with a dashed target, hover tooltip and a hidden table.
 *  Days without deliveries have no point; the line runs across them. */
export function OnTimeLineChart({ days, target = 95 }: { days: Day[]; target?: number }) {
  const [ref, W] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pts = days.flatMap((d, i) => (d.delivered ? [{ i, d, v: (d.on_time / d.delivered) * 100 }] : []));
  const vals = pts.map((p) => p.v);
  const ticks = niceTicks(Math.max(0, Math.min(...vals, target) - 1), Math.min(100, Math.max(...vals, target)), 4);
  const lo = ticks[0]!;
  const hi = ticks[ticks.length - 1]!;
  const n = Math.max(1, days.length - 1);
  const x = (i: number) => PAD.l + (i / n) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo || 1)) * (H - PAD.t - PAD.b);
  const base = H - PAD.b;
  const line = pts.map((p, k) => `${k ? "L" : "M"}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const area = pts.length ? `${line} L${x(pts[pts.length - 1]!.i)},${base} L${x(pts[0]!.i)},${base} Z` : "";
  const labelAt = [...new Set([0, Math.round(n / 4), Math.round(n / 2), Math.round((3 * n) / 4), n])];
  const hp = hover !== null ? pts[hover] : null;
  const last = pts[pts.length - 1];

  return (
    <figure className="m-0">
      <div ref={ref} className="relative w-full" style={{ height: H }} onMouseLeave={() => setHover(null)}>
        <svg
          width={W}
          height={H}
          className="absolute top-0 left-0 block"
          role="img"
          aria-label={`On-time delivery per day, ${days.length} days, target ${target}%`}
          onMouseMove={(e) => {
            if (!pts.length) return;
            const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
            let best = 0;
            pts.forEach((p, k) => {
              if (Math.abs(x(p.i) - px) < Math.abs(x(pts[best]!.i) - px)) best = k;
            });
            setHover(best);
          }}
        >
          <defs>
            <linearGradient id="otl-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="#111113" stopOpacity="0.08" />
              <stop offset="1" stopColor="#111113" stopOpacity="0" />
            </linearGradient>
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke="#e9e9e6" strokeDasharray="3 3" />
              <text x={0} y={y(t) + 4} className="fill-muted text-[11px]">
                {t}%
              </text>
            </g>
          ))}
          {area && <path d={area} fill="url(#otl-fill)" />}
          <line x1={PAD.l} x2={W - PAD.r} y1={y(target)} y2={y(target)} stroke="#18a058" strokeDasharray="4 4" />
          <text x={PAD.l + 6} y={y(target) + 15} className="fill-[#18a058] text-[11px] font-medium">
            Target {target}%
          </text>
          <line x1={PAD.l} x2={W - PAD.r} y1={base} y2={base} stroke="#111113" />
          <path d={line} fill="none" stroke="#111113" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {last && hover === null && <circle cx={x(last.i)} cy={y(last.v)} r="3.5" fill="#111113" stroke="#fff" strokeWidth="2" />}
          {labelAt.map((i) => (
            <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? "start" : i === n ? "end" : "middle"} className="fill-muted text-[11px]">
              {days[i] ? dayLabel(days[i].day) : ""}
            </text>
          ))}
          {hp && (
            <g>
              <line x1={x(hp.i)} x2={x(hp.i)} y1={PAD.t} y2={base} stroke="#c9c9c4" />
              <circle cx={x(hp.i)} cy={y(hp.v)} r="6" fill="#fff" stroke="#111113" strokeWidth="2.5" />
            </g>
          )}
        </svg>
        {hp && (
          <div
            className="pointer-events-none absolute z-10 min-w-[150px] rounded-xl bg-ink px-3 py-2.5 text-white shadow-pop"
            style={{
              left: x(hp.i),
              top: Math.max(0, Math.min(H - 76, y(hp.v) - 38)),
              transform: x(hp.i) > W * 0.6 ? "translateX(calc(-100% - 14px))" : "translateX(14px)",
            }}
          >
            <p className="text-[12px] text-white/65">{dayLabel(hp.d.day, { weekday: "short", month: "short", day: "numeric" })}</p>
            <p className="num mt-1.5 flex items-center justify-between gap-5 text-[12px]">
              <span className="flex items-center gap-1.5 text-white/80">
                <span className="size-2 rounded-full bg-white" /> On time
              </span>
              <span className="font-semibold">{hp.v.toFixed(1)}%</span>
            </p>
            <p className="num mt-1 flex items-center justify-between gap-5 text-[12px]">
              <span className="flex items-center gap-1.5 text-white/80">
                <span className="size-2 rounded-full bg-[#f0484a]" /> Late loads
              </span>
              <span className="font-semibold">{hp.d.late}</span>
            </p>
          </div>
        )}
      </div>
      <table className="sr-only">
        <caption>On-time delivery per day</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Delivered</th>
            <th scope="col">On time</th>
            <th scope="col">Late</th>
            <th scope="col">On-time share</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.day}>
              <th scope="row">{d.day}</th>
              <td>{d.delivered}</td>
              <td>{d.on_time}</td>
              <td>{d.late}</td>
              <td>{d.delivered ? `${((d.on_time / d.delivered) * 100).toFixed(1)}%` : "No deliveries"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
