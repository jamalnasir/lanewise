import type { CustomerOnTime } from "@/lib/api";
import { fmtDateWith } from "@/lib/format";

/** On-time % per day or week with a dashed target line. Pure SVG, rendered on the server.
 *  Buckets without deliveries leave a gap rather than pretending to be 0% or 100%. */
export function OnTimeLine({ data, target = 95 }: { data: CustomerOnTime; target?: number }) {
  const W = 820;
  const H = 230;
  const pad = { l: 52, r: 12, t: 12, b: 34 };
  const pts = data.buckets.map((b, i) => ({ i, b, v: b.delivered ? (b.on_time / b.delivered) * 100 : null }));
  const values = pts.flatMap((p) => (p.v === null ? [] : [p.v]));
  const min = Math.max(0, Math.floor(Math.min(...values, target) - 3));
  const max = 100;
  const n = Math.max(1, pts.length - 1);
  const x = (i: number) => pad.l + (i / n) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - min) / (max - min || 1)) * (H - pad.t - pad.b);
  // Line segments between consecutive buckets that both have deliveries.
  const segments: string[] = [];
  let current = "";
  for (const p of pts) {
    if (p.v === null) {
      if (current) segments.push(current);
      current = "";
      continue;
    }
    current += `${current ? " L" : "M"}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`;
  }
  if (current) segments.push(current);
  const label = (d: string) => fmtDateWith(`${d}T12:00:00Z`, "UTC", { month: "short", day: "numeric" });
  const ticks = [...new Set([0, Math.round(n / 4), Math.round(n / 2), Math.round((n * 3) / 4), n])].filter((i) => i < pts.length);
  const unit = data.bucket === "week" ? "Week of " : "";

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`On-time delivery, last ${data.days} days, by ${data.bucket}`}>
      {[min, Math.round((min + max) / 2), max].map((v) => (
        <g key={v}>
          <text x={pad.l - 14} y={y(v) + 4} textAnchor="end" className="fill-muted text-[12px]">
            {v}%
          </text>
          <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="#efeff2" />
        </g>
      ))}
      <line x1={pad.l} x2={W - pad.r} y1={y(target)} y2={y(target)} stroke="#16a34a" strokeDasharray="5 5" strokeWidth="1.4" />
      <text x={pad.l + 8} y={y(target) + 18} className="fill-ok text-[12px] font-medium">
        Target {target}%
      </text>
      {segments.map((d) => (
        <path key={d} d={d} fill="none" stroke="#0e0e12" strokeWidth="2" strokeLinejoin="round" />
      ))}
      {pts.map((p) =>
        p.v === null ? null : (
          <circle key={p.i} cx={x(p.i)} cy={y(p.v)} r={pts.length > 40 ? 2.5 : 3.5} fill={p.v < target ? "#d97706" : "#0e0e12"}>
            <title>{`${unit}${label(p.b.start)}: ${p.v.toFixed(1)}% on time (${p.b.on_time} of ${p.b.delivered})`}</title>
          </circle>
        ),
      )}
      <line x1={pad.l} x2={pad.l} y1={pad.t} y2={H - pad.b} stroke="#0e0e12" strokeWidth="1.2" />
      <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} stroke="#0e0e12" strokeWidth="1.2" />
      {ticks.map((i) => (
        <text key={i} x={x(i)} y={H - 8} textAnchor="middle" className="fill-muted text-[12px]">
          {label(pts[i]!.b.start)}
        </text>
      ))}
    </svg>
  );
}
