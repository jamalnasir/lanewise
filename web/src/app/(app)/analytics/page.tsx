import clsx from "clsx";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { OnTimeChart } from "@/components/OnTimeChart";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, CompanyMark, Panel } from "@/components/ui";
import { api, type Analytics } from "@/lib/api";
import { pct } from "@/lib/fleet";
import { fmtDateWith, fmtInt, fmtMoney } from "@/lib/format";

export const metadata = { title: "Analytics" };

const PERIODS = [7, 30, 90] as const;

function delta(cur: number | null | undefined, prev: number | null | undefined, kind: "pts" | "pct") {
  if (cur == null || prev == null || prev === 0) return null;
  const d = kind === "pts" ? (cur - prev) * 100 : ((cur - prev) / prev) * 100;
  return { text: `${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(1)}${kind === "pts" ? " pts" : "%"}`, good: d >= 0 };
}

function Kpi({ label, value, note, change }: { label: string; value: string; note: string; change?: { text: string; good: boolean } | null }) {
  return (
    <div className="flex-1 border-r border-line pr-6 last:border-0">
      <p className="eyebrow">{label}</p>
      <p className="mt-1 flex items-center gap-2">
        <span className="num text-[26px] tracking-[-0.02em] font-light">{value}</span>
        {change && <span className={clsx("num rounded-full px-2 py-0.5 text-[11.5px] font-medium", change.good ? "bg-[#ecfccb] text-[#3f6212]" : "bg-bad-bg text-bad")}>{change.text}</span>}
      </p>
      <p className="text-[12px] text-muted">{note}</p>
    </div>
  );
}

function VolumeChart({ data }: { data: Analytics["series"] }) {
  const W = 820;
  const H = 220;
  const pad = { l: 40, r: 8, t: 10, b: 28 };
  const max = Math.max(1, ...data.map((d) => d.delivered));
  const bw = (W - pad.l - pad.r) / data.length;
  const y = (v: number) => pad.t + (1 - v / max) * (H - pad.t - pad.b);
  const every = Math.ceil(data.length / 8);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Deliveries per day, late part in red">
      {[0, Math.round(max / 2), max].map((v) => (
        <g key={v}>
          <text x={pad.l - 8} y={y(v) + 4} textAnchor="end" className="fill-muted text-[11.5px]">
            {v}
          </text>
          <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="#efeff2" />
        </g>
      ))}
      {data.map((d, i) => {
        const x = pad.l + i * bw + bw * 0.18;
        const w = bw * 0.64;
        return (
          <g key={d.day}>
            <title>{`${d.day}: ${d.delivered} delivered, ${d.late} late`}</title>
            <rect x={x} y={y(d.on_time)} width={w} height={H - pad.b - y(d.on_time)} rx={2} fill="#d4d4da" />
            {d.late > 0 && <rect x={x} y={y(d.delivered)} width={w} height={y(d.on_time) - y(d.delivered)} rx={2} fill="#d92d20" />}
            {i % every === 0 && (
              <text x={x + w / 2} y={H - 8} textAnchor="middle" className="fill-muted text-[11.5px]">
                {fmtDateWith(d.day, "UTC", { month: "short", day: "numeric" })}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const sp = await searchParams;
  const days = PERIODS.find((p) => String(p) === sp.days) ?? 30;
  let a: Analytics;
  try {
    a = await api.analytics(days);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Intelligence / Analytics" title="Analytics" />
        <ApiErrorState error={e} />
      </>
    );
  }
  // On-time per day; days without deliveries carry the previous day's value.
  const series = a.series.reduce<number[]>((out, d) => {
    const prev = out.length ? out[out.length - 1]! : a.on_time_rate !== null ? a.on_time_rate * 100 : 100;
    return [...out, d.delivered ? (d.on_time / d.delivered) * 100 : prev];
  }, []);
  const topRevenue = Math.max(1, ...a.by_customer.map((c) => Number(c.revenue)));
  const mixTotal = Object.values(a.delay_mix).reduce((n, v) => n + v, 0);

  return (
    <>
      <Topbar
        breadcrumb={`Intelligence / Analytics · ${fmtDateWith(a.start, "UTC", { month: "short", day: "numeric" })} to ${fmtDateWith(a.end, "UTC", { month: "short", day: "numeric" })}`}
        title="Analytics"
        actions={
          <nav className="flex h-11 items-center rounded-full bg-panel p-1 text-[13px]" aria-label="Period">
            {PERIODS.map((p) => (
              <Link key={p} href={`/analytics?days=${p}`} aria-current={days === p ? "page" : undefined} className={clsx("rounded-full px-4 py-2", days === p ? "bg-white font-medium shadow-card" : "text-muted hover:text-ink")}>
                {p === 90 ? "Quarter" : `${p} days`}
              </Link>
            ))}
          </nav>
        }
      />

      <div className="mb-7 flex gap-6">
        <Kpi label="On-time delivery" value={pct(a.on_time_rate)} note="target 95%" change={delta(a.on_time_rate, a.on_time_rate_prev, "pts")} />
        <Kpi label="Freight revenue" value={fmtMoney(Number(a.revenue), true)} note={`vs ${fmtMoney(Number(a.revenue_prev), true)} prior ${days} days`} change={delta(Number(a.revenue), Number(a.revenue_prev), "pct")} />
        <Kpi label="Deliveries" value={fmtInt(a.delivered)} note="completed" />
        <Kpi label="Revenue per mile" value={a.revenue_per_mile ? `$${Number(a.revenue_per_mile).toFixed(2)}` : "—"} note={a.revenue_per_shipment ? `$${Number(a.revenue_per_shipment).toFixed(0)} per shipment` : "—"} />
        <Kpi label="Exceptions / 100 loads" value={a.exceptions_per_100 !== null ? a.exceptions_per_100.toFixed(1) : "—"} note="late or failed" />
        <Kpi label="Fleet utilization" value={pct(a.fleet_utilization)} note="vehicles that delivered" />
      </div>

      <div className="grid grid-cols-[1fr_380px] gap-5">
        <div className="min-w-0 space-y-5">
          <Panel className="p-6">
            <p className="text-[16px] font-medium">On-time delivery</p>
            <p className="mb-2 text-[12px] text-muted">Share of each day&apos;s deliveries inside their window · dashed line is the 95% target</p>
            {a.delivered ? <OnTimeChart series={series} start={new Date(`${a.start}T12:00:00Z`)} /> : <p className="py-10 text-center text-muted">No deliveries in this period.</p>}
          </Panel>
          <Panel className="p-6">
            <p className="text-[16px] font-medium">Shipment volume</p>
            <p className="mb-2 text-[12px] text-muted">Deliveries per day · late deliveries in red</p>
            <VolumeChart data={a.series} />
          </Panel>
          <Panel className="p-6">
            <p className="text-[16px] font-medium">Busiest lanes</p>
            <table className="mt-3 w-full text-left text-[13px]">
              <thead>
                <tr className="eyebrow">
                  <th className="pb-2 font-medium">Lane</th>
                  <th className="pb-2 text-right font-medium">Shipments</th>
                  <th className="pb-2 text-right font-medium">On-time</th>
                  <th className="pb-2 text-right font-medium">Avg delay</th>
                </tr>
              </thead>
              <tbody>
                {a.lanes.map((l) => (
                  <tr key={l.lane} className="border-t border-line">
                    <td className="py-2.5">{l.lane}</td>
                    <td className="num py-2.5 text-right">{l.shipments}</td>
                    <td className={clsx("num py-2.5 text-right", l.on_time_rate !== null && l.on_time_rate < 0.95 && "text-warn")}>{pct(l.on_time_rate)}</td>
                    <td className="num py-2.5 text-right text-muted">{l.avg_delay_minutes} min</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        </div>

        <aside className="space-y-5">
          <Panel className="p-5">
            <p className="text-[15px] font-medium">Revenue by customer</p>
            <ul className="mt-3 space-y-3">
              {a.by_customer.map((c) => (
                <li key={c.customer_id}>
                  <Link href={`/customers/${c.customer_id}`} className="flex items-center gap-2.5 text-[13px] hover:text-brand">
                    <CompanyMark name={c.name} size={24} />
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    <span className="num font-medium">{fmtMoney(Number(c.revenue), true)}</span>
                  </Link>
                  <div className="mt-1.5 h-1.5 rounded-full bg-panel-2">
                    <div className="h-full rounded-full bg-ink" style={{ width: `${(Number(c.revenue) / topRevenue) * 100}%` }} />
                  </div>
                </li>
              ))}
              {a.by_customer.length === 0 && <li className="text-[13px] text-muted">No revenue yet.</li>}
            </ul>
          </Panel>
          <Panel className="p-5">
            <p className="text-[15px] font-medium">Exception mix</p>
            <ul className="mt-3 space-y-2 text-[13px]">
              {Object.entries(a.delay_mix).map(([k, v]) => (
                <li key={k} className="flex items-center justify-between">
                  <span>{k}</span>
                  <span className="num text-muted">
                    {v} · {mixTotal ? Math.round((v / mixTotal) * 100) : 0}%
                  </span>
                </li>
              ))}
              {mixTotal === 0 && <li className="text-muted">No late or failed deliveries.</li>}
            </ul>
          </Panel>
          <Panel className="p-5">
            <p className="text-[15px] font-medium">Drivers</p>
            <ul className="mt-3 space-y-2.5">
              {a.drivers.map((d) => (
                <li key={d.name} className="flex items-center gap-2.5 text-[13px]">
                  <Avatar name={d.name} size={26} />
                  {d.driver_id ? (
                    <Link href={`/drivers/${d.driver_id}`} className="min-w-0 flex-1 truncate hover:text-brand">
                      {d.name}
                    </Link>
                  ) : (
                    <span className="min-w-0 flex-1 truncate">{d.name}</span>
                  )}
                  <span className="num text-muted">{d.deliveries}</span>
                  <span className={clsx("num w-14 text-right", d.on_time_rate !== null && d.on_time_rate < 0.95 && "text-warn")}>{pct(d.on_time_rate)}</span>
                </li>
              ))}
            </ul>
          </Panel>
        </aside>
      </div>
    </>
  );
}
