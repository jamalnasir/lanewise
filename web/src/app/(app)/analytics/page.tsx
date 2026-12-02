import clsx from "clsx";
import { ChevronDown, Download, FileSpreadsheet, FileText } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { MixDonut } from "@/components/analytics/MixDonut";
import { OnTimeLineChart } from "@/components/analytics/OnTimeLineChart";
import { SparkCard } from "@/components/analytics/SparkCard";
import { VolumeBarChart } from "@/components/analytics/VolumeBarChart";
import { ApiErrorState } from "@/components/ApiErrorState";
import { Kpi, KpiStrip, type KpiCompare } from "@/components/home/HomeWidgets";
import { Topbar } from "@/components/shell/Topbar";
import { AnalystPanel } from "@/components/analytics/AnalystPanel";
import { ScheduleReportButton } from "@/components/analytics/ScheduleReport";
import { Avatar, CompanyMark } from "@/components/ui";
import { api, getMe, type AnalystInsight, type Analytics, type Me, type Suggestion } from "@/lib/api";
import { canOperate } from "@/lib/roles";
import { pct } from "@/lib/fleet";
import { fmtDateWith, fmtInt, fmtMoney } from "@/lib/format";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Analytics" };

const PERIODS = [7, 30, 90] as const;
const TARGET = 0.95;

function delta(cur: number | null | undefined, prev: number | null | undefined, kind: "pts" | "pct"): KpiCompare | null {
  if (cur == null || prev == null || prev === 0) return null;
  const d = kind === "pts" ? (cur - prev) * 100 : ((cur - prev) / prev) * 100;
  return { chip: `${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(1)}${kind === "pts" ? " pts" : "%"}`, tone: d >= 0 ? "lime" : "bad", text: "" };
}

function Card({ title, sub, aside, className, children }: { title: string; sub?: ReactNode; aside?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={clsx("relative flex min-w-0 flex-col gap-3 overflow-hidden rounded-3xl bg-panel p-5", className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[15px] leading-5 font-medium">{title}</h2>
          {sub && <p className="mt-1 truncate text-[12px] text-muted">{sub}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

const fmtMinutes = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, "0")}m` : `${Math.round(m)} min`);

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  const days = PERIODS.find((p) => String(p) === sp.days) ?? 30;
  let a: Analytics;
  let insight: AnalystInsight | null = null;
  let actions: Suggestion[] = [];
  let me: Me | null = null;
  try {
    const [aRes, iRes, sRes, meRes] = await Promise.all([
      api.analytics(days),
      api.analystInsight(days).catch(() => null),
      api.suggestions({ status: "open", actionable: true, limit: 10 }).catch(() => null),
      getMe().catch(() => null),
    ]);
    a = aRes;
    insight = iRes;
    actions = sRes?.items ?? [];
    me = meRes;
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Intelligence / Analytics" title="Analytics" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  const revenue = Number(a.revenue);
  const top5 = a.by_customer.slice(0, 5).reduce((n, c) => n + Number(c.revenue), 0);
  const topRevenue = Math.max(1, ...a.by_customer.map((c) => Number(c.revenue)));
  const mix = Object.entries(a.delay_mix).map(([label, value]) => ({ label, value, short: label.replace(/ late$/, "").replace(/ delivery$/, "").toLowerCase() }));
  const mixTotal = mix.reduce((n, m) => n + m.value, 0);
  const late = a.series.reduce((n, d) => n + d.late, 0);
  const onTimeChange = delta(a.on_time_rate, a.on_time_rate_prev, "pts");
  const revenueChange = delta(revenue, Number(a.revenue_prev), "pct");
  const range = `${fmtDateWith(a.start, "UTC", { month: "short", day: "numeric" })} to ${fmtDateWith(a.end, "UTC", { month: "short", day: "numeric" })}`;
  const periodWord = days === 90 ? "quarter" : `${days} days`;

  return (
    <>
      <Topbar
        breadcrumb={`Intelligence / Analytics · ${range}`}
        title="Analytics"
        actions={
          <>
            <nav className="flex h-10 items-center rounded-full bg-panel p-1 text-[12px]" aria-label="Period">
            {PERIODS.map((p) => (
              <Link
                key={p}
                href={`/analytics?days=${p}`}
                aria-current={days === p ? "page" : undefined}
                className={clsx("flex h-8 items-center rounded-full px-3.5", days === p ? "bg-white font-medium text-ink shadow-card" : "text-muted hover:text-ink")}
              >
                {p === 90 ? "Quarter" : `${p} days`}
              </Link>
            ))}
            </nav>
            <details className="group relative">
              <summary className="flex h-10 cursor-pointer list-none items-center gap-2 rounded-full border border-line-strong bg-white px-4 text-[13px] font-medium select-none hover:bg-panel [&::-webkit-details-marker]:hidden">
                <Download size={16} /> Export report
                <ChevronDown size={14} className="text-muted transition group-open:rotate-180" />
              </summary>
              <div className="absolute top-12 right-0 z-30 w-[260px] rounded-2xl border border-line bg-white p-1.5 shadow-pop">
                {(
                  [
                    ["xlsx", FileSpreadsheet, "Excel workbook", "Formatted sheets, totals and highlights"],
                    ["csv", FileText, "CSV", "Plain data for other tools"],
                  ] as const
                ).map(([format, Icon, label, hint]) => (
                  <a
                    key={format}
                    href={`/api/analytics/export?days=${days}&format=${format}`}
                    download
                    className="flex items-start gap-3 rounded-xl px-3 py-2.5 hover:bg-panel"
                  >
                    <Icon size={16} className="mt-0.5 shrink-0 text-brand" />
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium">{label}</span>
                      <span className="block text-[12px] text-muted">{hint}</span>
                    </span>
                  </a>
                ))}
              </div>
            </details>
            {me && canOperate(me.role) && (
              <ScheduleReportButton className="flex h-10 items-center gap-2 rounded-full bg-brand px-4 text-[13px] font-medium text-white hover:bg-brand-600" />
            )}
          </>
        }
      />

      <div className="mb-6">
        <KpiStrip>
          {[
            <Kpi key="ot" label="On-time delivery" value={pct(a.on_time_rate)} compare={{ ...onTimeChange, text: `target ${TARGET * 100}%` }} />,
            <Kpi
              key="rpm"
              label="Revenue per mile"
              value={a.revenue_per_mile ? `$${Number(a.revenue_per_mile).toFixed(2)}` : "—"}
              compare={{ text: a.revenue_per_shipment ? `$${Number(a.revenue_per_shipment).toFixed(0)} per shipment` : "No delivered miles yet" }}
            />,
            <Kpi key="rev" label="Freight revenue" value={fmtMoney(revenue, true)} compare={{ ...revenueChange, text: `vs ${fmtMoney(Number(a.revenue_prev), true)} prior ${periodWord}` }} />,
            <Kpi
              key="exc"
              label="Exceptions / 100 loads"
              value={a.exceptions_per_100 !== null ? a.exceptions_per_100.toFixed(1) : "—"}
              href="/exceptions"
              compare={{ text: "late or failed deliveries" }}
            />,
            <Kpi key="util" label="Fleet utilization" value={pct(a.fleet_utilization)} compare={{ text: "vehicles that delivered" }} />,
            <Kpi key="del" label="Deliveries" value={fmtInt(a.delivered)} compare={{ text: `completed in ${periodWord}` }} />,
          ]}
        </KpiStrip>
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(300px,400px)]">
        <div className="min-w-0 space-y-5">
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
            <Card
              title="On-time delivery"
              sub={`Daily · dashed line is the ${TARGET * 100}% target`}
              aside={
                <span className="flex shrink-0 items-center gap-2 text-[12px] text-ink-2">
                  <span className="h-0.5 w-4 rounded-full bg-ink" /> This period
                </span>
              }
            >
              {a.delivered ? <OnTimeLineChart days={a.series} target={TARGET * 100} /> : <p className="py-16 text-center text-[13px] text-muted">No deliveries in this period.</p>}
            </Card>

            <Card title="Revenue by customer" sub={a.by_customer.length > 5 && revenue ? `Last ${periodWord} · top 5 drive ${Math.round((top5 / revenue) * 100)}%` : `Last ${periodWord}`}>
              <ul className="space-y-3.5">
                {a.by_customer.slice(0, 5).map((c, i) => {
                  const v = Number(c.revenue);
                  return (
                    <li key={c.customer_id}>
                      <Link href={`/customers/${c.customer_id}`} className="group relative flex flex-col gap-2" title={`${c.name}: ${fmtMoney(v)} from ${c.shipments} shipments`}>
                        <span className="pointer-events-none absolute -inset-x-2 -inset-y-1.5 rounded-[10px] bg-ink/5 opacity-0 transition-opacity group-hover:opacity-100" />
                        <span className="relative flex items-center gap-2">
                          <CompanyMark name={c.name} size={20} />
                          <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{c.name}</span>
                          <span className="num shrink-0 text-[13px] font-semibold">
                            {fmtMoney(v, true)}
                            {i === 0 && revenue ? ` · ${Math.round((v / revenue) * 100)}%` : ""}
                          </span>
                        </span>
                        <span className="relative block h-1.5 overflow-hidden rounded-full bg-[#ebebe8]">
                          <span className="block h-full rounded-full bg-ink" style={{ width: `${(v / topRevenue) * 100}%` }} />
                        </span>
                      </Link>
                    </li>
                  );
                })}
                {a.by_customer.length === 0 && <li className="text-[13px] text-muted">No revenue yet.</li>}
              </ul>
            </Card>

            <Card title="Shipment volume" sub={`Last ${Math.min(14, a.series.length)} days · late deliveries in red`}>
              <VolumeBarChart days={a.series.slice(-14)} today={today} />
            </Card>

            <Card title="Exception mix" sub="Late and failed deliveries, by how late">
              {mixTotal ? (
                <div className="flex flex-1 items-center">
                  <MixDonut items={mix} />
                </div>
              ) : (
                <p className="py-12 text-center text-[13px] text-muted">No late or failed deliveries.</p>
              )}
            </Card>
          </div>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
            <SparkCard
              label="Revenue per shipment"
              value={a.revenue_per_shipment ? `$${Number(a.revenue_per_shipment).toFixed(0)}` : "—"}
              note="per delivered load"
              points={a.series.map((d) => (d.delivered ? Number(d.revenue) / d.delivered : null))}
              pointLabel="Revenue per delivered load, per day"
            />
            <SparkCard label="Avg transit time" value={a.avg_transit_minutes !== null ? fmtMinutes(a.avg_transit_minutes) : "—"} note="pickup to delivery" />
            <SparkCard
              label="Deliveries per day"
              value={(a.delivered / Math.max(1, a.series.length)).toFixed(1)}
              note={`${fmtInt(a.delivered)} in ${periodWord}`}
              points={a.series.map((d) => d.delivered)}
              pointLabel="Deliveries per day"
            />
            <SparkCard
              label="Late deliveries"
              value={fmtInt(late)}
              note={a.delivered ? `${((late / a.delivered) * 100).toFixed(1)}% of deliveries` : "no deliveries"}
              tone={a.delivered && late / a.delivered > 1 - TARGET ? "bad" : "good"}
              points={a.series.map((d) => d.late)}
              pointLabel="Late deliveries per day"
            />
          </div>

          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="overflow-hidden rounded-3xl border border-line bg-white">
              <div className="flex items-baseline justify-between gap-3 px-5 pt-4 pb-3">
                <h2 className="text-[15px] font-medium">Busiest lanes</h2>
                <span className="text-[12px] text-muted">Top {a.lanes.length} by shipments</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-left text-[13px]">
                  <thead>
                    <tr className="eyebrow h-10 bg-[#f6f6f4]">
                      <th className="pl-5 font-medium">Lane</th>
                      <th className="px-2 text-right font-medium">Shipments</th>
                      <th className="px-2 text-right font-medium">On-time</th>
                      <th className="pr-5 pl-2 text-right font-medium">Avg delay</th>
                    </tr>
                  </thead>
                  <tbody>
                    {a.lanes.map((l) => (
                      <tr key={l.lane} className="h-12 border-t border-line">
                        <td className="pl-5 font-medium">{l.lane}</td>
                        <td className="num px-2 text-right">{l.shipments}</td>
                        <td className={clsx("num px-2 text-right font-medium", l.on_time_rate !== null && l.on_time_rate < TARGET ? "text-warn" : "text-ink")}>{pct(l.on_time_rate)}</td>
                        <td className="num pr-5 pl-2 text-right text-muted">{l.avg_delay_minutes} min</td>
                      </tr>
                    ))}
                    {a.lanes.length === 0 && (
                      <tr className="border-t border-line">
                        <td colSpan={4} className="py-10 text-center text-muted">
                          No shipments in this period.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            <Card title="Drivers" sub={`Deliveries and on-time share, last ${periodWord}`} className="h-full">
              <div className="flex items-center gap-2.5 text-[11px] font-medium tracking-[0.055em] text-muted uppercase">
                <span className="flex-1">Driver</span>
                <span className="w-10 text-right">Loads</span>
                <span className="w-[108px] text-right">On-time</span>
              </div>
              <ul className="divide-y divide-line">
                {a.drivers.map((d) => {
                  const low = d.on_time_rate !== null && d.on_time_rate < TARGET;
                  return (
                    <li key={d.name} className="flex h-11 items-center gap-2.5 text-[13px]">
                      <Avatar name={d.name} size={24} />
                      {d.driver_id ? (
                        <Link href={`/drivers/${d.driver_id}`} className="min-w-0 flex-1 truncate font-medium hover:text-brand">
                          {d.name}
                        </Link>
                      ) : (
                        <span className="min-w-0 flex-1 truncate font-medium">{d.name}</span>
                      )}
                      <span className="num w-10 text-right text-muted">{d.deliveries}</span>
                      <span className="flex w-[108px] items-center justify-end gap-2">
                        <span className="block h-1.5 w-12 overflow-hidden rounded-full bg-[#ebebe8]">
                          <span className={clsx("block h-full rounded-full", low ? "bg-[#f59e0b]" : "bg-ink")} style={{ width: `${(d.on_time_rate ?? 0) * 100}%` }} />
                        </span>
                        <span className={clsx("num w-12 text-right font-medium", low ? "text-warn" : "text-ink")}>{pct(d.on_time_rate)}</span>
                      </span>
                    </li>
                  );
                })}
                {a.drivers.length === 0 && <li className="py-6 text-center text-[13px] text-muted">No deliveries yet.</li>}
              </ul>
              <p className="mt-auto text-[12px] text-muted">Amber: below the {TARGET * 100}% target.</p>
            </Card>
          </div>
        </div>

        <aside className="min-w-0 xl:sticky xl:top-4 xl:self-start">
          {insight ? (
            <AnalystPanel insight={insight} actions={actions} days={days} me={me?.user.name || me?.user.email || "You"} canAct={me ? canOperate(me.role) : false} />
          ) : (
            <Card title="Operations analyst" className="h-full">
              <p className="text-[13px] text-muted">The analyst couldn&apos;t load right now.</p>
            </Card>
          )}
        </aside>
      </div>
    </>
  );
}
