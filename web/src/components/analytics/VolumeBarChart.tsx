"use client";

import { useState } from "react";

import { dayLabel, niceTicks, useWidth } from "@/components/analytics/useWidth";

type Day = { day: string; delivered: number; on_time: number; late: number };

const H = 190;
const PAD = { l: 34, r: 0, t: 8, b: 26 };

/** A rectangle with rounded top corners only. */
function roundTop(x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, h, w / 2);
  return `M${x},${y + h} V${y + rr} Q${x},${y} ${x + rr},${y} H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + h} Z`;
}

/** Deliveries per day: grey bars with the late part as a red cap on top; today is black on a
 *  shaded column. Hover for numbers; a hidden table carries the same data. */
export function VolumeBarChart({ days, today }: { days: Day[]; today: string }) {
  const [ref, W] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const ticks = niceTicks(0, Math.max(4, ...days.map((d) => d.delivered)), 4);
  const top = ticks[ticks.length - 1]!;
  const step = (W - PAD.l - PAD.r) / Math.max(1, days.length);
  const bw = Math.max(3, Math.min(28, step * 0.62));
  const base = H - PAD.b;
  const h = (v: number) => (v / top) * (base - PAD.t);
  const y = (v: number) => base - h(v);
  const every = Math.max(1, Math.ceil(days.length / Math.max(2, Math.floor((W - PAD.l) / 56))));
  const hd = hover !== null ? days[hover] : null;
  const todayIdx = days.findIndex((d) => d.day === today);

  return (
    <figure className="m-0">
      <div ref={ref} className="relative w-full" style={{ height: H }} onMouseLeave={() => setHover(null)}>
        <svg width={W} height={H} className="absolute top-0 left-0 block" role="img" aria-label={`Deliveries per day over ${days.length} days, late deliveries in red`}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke={t === 0 ? "#d6d6d2" : "#e9e9e6"} strokeDasharray={t === 0 ? undefined : "3 3"} />
              <text x={0} y={y(t) + 4} className="fill-muted text-[11px]">
                {t}
              </text>
            </g>
          ))}
          {days.map((d, i) => {
            const cx = PAD.l + i * step + step / 2;
            const x = cx - bw / 2;
            const isToday = i === todayIdx;
            const barH = h(d.delivered);
            const capH = d.late ? Math.min(barH, Math.max(3, h(d.late))) : 0;
            const r = Math.min(4, bw / 3);
            // Keep labels apart: skip the regular label just before "Today".
            const showLabel = isToday || (i % every === 0 && (todayIdx < 0 || todayIdx - i >= every || i > todayIdx));
            return (
              <g key={d.day} onMouseEnter={() => setHover(i)}>
                <rect
                  x={PAD.l + i * step + 1}
                  y={PAD.t}
                  width={Math.max(0, step - 2)}
                  height={base - PAD.t}
                  rx={Math.min(8, step / 4)}
                  fill={isToday ? "#111113" : hover === i ? "#111113" : "transparent"}
                  fillOpacity={isToday ? 0.05 : 0.035}
                />
                {barH > 0 && <path d={roundTop(x, base - barH, bw, barH, r)} fill={isToday ? "#111113" : "#d6d6d2"} />}
                {capH > 0 && <path d={roundTop(x, base - barH, bw, capH, r)} fill="#f0484a" />}
                {showLabel && (
                  <text x={cx} y={H - 6} textAnchor={i === days.length - 1 ? "end" : "middle"} className={isToday ? "fill-ink text-[11px] font-medium" : "fill-muted text-[11px]"}>
                    {isToday ? "Today" : dayLabel(d.day)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        {hd && hover !== null && (
          <div
            className="pointer-events-none absolute z-10 min-w-[170px] rounded-xl bg-ink px-3 py-2.5 text-white shadow-pop"
            style={{
              left: PAD.l + hover * step + step / 2,
              top: Math.max(0, y(hd.delivered) - 20),
              transform: hover > days.length * 0.6 ? "translateX(calc(-100% - 12px))" : "translateX(12px)",
            }}
          >
            <p className="text-[12px] text-white/65">
              {hover === todayIdx ? "Today" : dayLabel(hd.day, { weekday: "short", month: "short", day: "numeric" })} · {hd.delivered} delivered
            </p>
            <p className="num mt-1.5 flex items-center justify-between gap-5 text-[12px]">
              <span className="flex items-center gap-1.5 text-white/80">
                <span className="size-2 rounded-full bg-white" /> On time
              </span>
              <span className="font-semibold">{hd.on_time}</span>
            </p>
            <p className="num mt-1 flex items-center justify-between gap-5 text-[12px]">
              <span className="flex items-center gap-1.5 text-white/80">
                <span className="size-2 rounded-full bg-[#f0484a]" /> Late
              </span>
              <span className="font-semibold">
                {hd.late}
                {hd.delivered ? ` · ${((hd.late / hd.delivered) * 100).toFixed(1)}%` : ""}
              </span>
            </p>
          </div>
        )}
      </div>
      <table className="sr-only">
        <caption>Deliveries per day</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Delivered</th>
            <th scope="col">On time</th>
            <th scope="col">Late</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.day}>
              <th scope="row">{d.day}</th>
              <td>{d.delivered}</td>
              <td>{d.on_time}</td>
              <td>{d.late}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
