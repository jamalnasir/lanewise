import clsx from "clsx";
import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, Pill, TabLink, type Tone } from "@/components/ui";
import { api, type ExceptionsPage } from "@/lib/api";
import { fmtInt, fmtMoney, fmtTime } from "@/lib/format";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Exceptions" };

const SEVERITIES = ["all", "critical", "high", "medium", "low"] as const;
const TONE: Record<string, Tone> = { critical: "bad", high: "warn", medium: "brand", low: "neutral" };
const KIND: Record<string, string> = {
  failed_delivery: "Failed delivery",
  late: "Late",
  at_risk: "At risk",
  unassigned: "No driver",
  store_sync: "Store sync",
  tracking_update: "Store tracking",
  return_request: "Return",
  vehicle: "Vehicle",
  driver_document: "Driver papers",
};

function Kpi({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="flex-1 border-r border-line pr-6 last:border-0">
      <p className="eyebrow">{label}</p>
      <p className="num mt-1 text-[28px] tracking-[-0.02em] font-light">{value}</p>
      <p className="text-[12px] text-muted">{note}</p>
    </div>
  );
}

export default async function ExceptionsRoute({ searchParams }: { searchParams: Promise<{ severity?: string }> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  const severity = SEVERITIES.find((s) => s === sp.severity) ?? "all";
  let data: ExceptionsPage;
  try {
    data = await api.exceptions(severity === "all" ? undefined : severity);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Operations / Exceptions" title="Exceptions" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const c = data.counts;
  const k = data.by_kind;

  return (
    <>
      <Topbar breadcrumb="Operations / Exceptions" title="Exceptions" subtitle="Everything that needs a person, across shipments, stores, returns, vehicles and drivers." />

      <div className="mb-7 flex gap-6">
        <Kpi label="Open exceptions" value={fmtInt(c.all)} note={`${c.critical} critical · ${c.high} high`} />
        <Kpi label="Failed deliveries" value={fmtInt(k.failed_delivery ?? 0)} note="Need a redelivery" />
        <Kpi label="Running late" value={fmtInt(k.late ?? 0)} note={`${fmtInt(data.late_minutes_total)} min behind in total`} />
        <Kpi label="Freight at risk" value={fmtMoney(Number(data.value_at_risk))} note="Charges on failed and late loads" />
        <Kpi label="Fleet and papers" value={fmtInt((k.vehicle ?? 0) + (k.driver_document ?? 0))} note="Vehicles and driver documents" />
      </div>

      <nav className="mb-5 flex gap-8 border-b border-line" aria-label="Severity">
        {SEVERITIES.map((s) => (
          <TabLink key={s} href={s === "all" ? "/exceptions" : `/exceptions?severity=${s}`} active={severity === s} count={c[s]}>
            {s === "all" ? "All" : s[0]!.toUpperCase() + s.slice(1)}
          </TabLink>
        ))}
      </nav>

      <div className="overflow-hidden rounded-3xl bg-panel p-1.5">
        <table className="w-full border-separate border-spacing-0 text-left text-[13px]">
          <thead>
            <tr className="eyebrow">
              <th className="py-4 pl-5 font-medium">Severity</th>
              <th className="py-4 pr-4 font-medium">Since</th>
              <th className="py-4 pr-4 font-medium">Ref</th>
              <th className="py-4 pr-4 font-medium">Exception</th>
              <th className="py-4 pr-4 font-medium">Impact</th>
              <th className="py-4 pr-4 font-medium">Owner</th>
              <th className="py-4 pr-5" />
            </tr>
          </thead>
          <tbody className="bg-white">
            {data.items.map((e, i) => {
              const td = clsx("py-3.5 pr-4 align-middle", i > 0 && "border-t border-line");
              return (
                <tr key={e.id} className="hover:bg-[#fafafb]">
                  <td className={clsx(td, "pl-5")}>
                    <Pill tone={TONE[e.severity]!}>{e.severity.toUpperCase()}</Pill>
                  </td>
                  <td className={clsx(td, "num text-[12.5px] text-muted")}>{e.occurred_at ? fmtTime(e.occurred_at, tz) : "—"}</td>
                  <td className={clsx(td, "font-mono text-[12.5px]")}>{e.ref}</td>
                  <td className={td}>
                    <p className="font-medium">{e.title}</p>
                    <p className="max-w-[420px] truncate text-[12px] text-muted" title={e.detail}>
                      {KIND[e.kind]} · {e.detail}
                    </p>
                  </td>
                  <td className={clsx(td, "text-[12.5px]", e.severity === "critical" || e.severity === "high" ? "text-bad" : "text-ink-2")}>{e.impact}</td>
                  <td className={td}>
                    {e.owner ? (
                      <span className="flex items-center gap-2 text-[12.5px]">
                        <Avatar name={e.owner} size={26} /> {e.owner.split(" ")[0]}
                      </span>
                    ) : (
                      <span className="text-[12px] text-muted">—</span>
                    )}
                  </td>
                  <td className={clsx(td, "pr-5 text-right")}>
                    <Link href={e.href} className="inline-flex items-center gap-1 text-[12.5px] font-medium text-brand hover:underline">
                      Open <ArrowRight size={14} />
                    </Link>
                  </td>
                </tr>
              );
            })}
            {data.items.length === 0 && (
              <tr>
                <td colSpan={7} className="py-14 text-center text-muted">
                  Nothing needs attention here.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
