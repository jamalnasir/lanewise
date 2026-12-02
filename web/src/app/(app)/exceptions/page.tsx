import clsx from "clsx";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { FilterChip } from "@/components/exceptions/FilterChip";
import { RowLink } from "@/components/exceptions/RowLink";
import { SeverityBadge } from "@/components/exceptions/SeverityBadge";
import { Kpi, KpiStrip } from "@/components/home/HomeWidgets";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar } from "@/components/ui";
import { api, type ExceptionItem, type ExceptionsPage } from "@/lib/api";
import { fmtDate, fmtInt, fmtMoney, fmtTime } from "@/lib/format";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Exceptions" };

const SEVERITIES = ["all", "critical", "high", "medium", "low"] as const;
const RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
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
const SORTS = [
  { v: "impact", label: "Severity" },
  { v: "newest", label: "Newest first" },
  { v: "oldest", label: "Oldest first" },
] as const;
const SIZES = ["10", "25", "50"];
const IMPACT_CLASS: Record<string, string> = {
  critical: "font-semibold text-[#c22427]",
  high: "font-semibold text-[#c22427]",
  medium: "font-semibold text-warn",
  low: "font-medium text-ink",
};

type SP = { severity?: string; kind?: string; owner?: string; sort?: string; page?: string; per?: string };

/** "Priya Natarajan" → "Priya N." */
const shortName = (n: string) => {
  const [first, ...rest] = n.trim().split(/\s+/);
  return rest.length ? `${first} ${rest[rest.length - 1]![0]}.` : (first ?? n);
};

function pageList(page: number, pages: number): (number | "…")[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const out: (number | "…")[] = [1];
  const from = Math.max(2, page - 1);
  const to = Math.min(pages - 1, page + 1);
  if (from > 2) out.push("…");
  for (let p = from; p <= to; p++) out.push(p);
  if (to < pages - 1) out.push("…");
  out.push(pages);
  return out;
}

function SeverityTab({ href, active, label, count }: { href: string; active: boolean; label: string; count: number }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={clsx(
        "-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-1 py-3 text-[13px]",
        active ? "border-ink font-semibold text-ink" : "border-transparent font-medium text-muted hover:text-ink",
      )}
    >
      {label}
      <span className={clsx("num inline-flex h-4 items-center rounded-full px-2 text-[12px] font-medium", active ? "bg-ink text-white" : "bg-panel-2 text-ink-2")}>{count}</span>
    </Link>
  );
}

export default async function ExceptionsRoute({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  const severity = SEVERITIES.find((s) => s === sp.severity) ?? "all";
  const kind = sp.kind && sp.kind in KIND ? sp.kind : undefined;
  const sort = SORTS.find((s) => s.v === sp.sort)?.v ?? "impact";
  const per = SIZES.includes(sp.per ?? "") ? Number(sp.per) : 25;
  let data: ExceptionsPage;
  try {
    // Always the full list: the KPIs, owner counts and kind filter need every item.
    data = await api.exceptions();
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
  const all = data.items;
  const owners = [...new Set(all.map((e) => e.owner).filter(Boolean))].sort();
  const owner = sp.owner === "none" || (sp.owner && owners.includes(sp.owner)) ? sp.owner : undefined;
  const unowned = all.filter((e) => !e.owner).length;

  const href = (patch: Partial<SP>) => {
    const next: SP = {
      severity: severity === "all" ? undefined : severity,
      kind,
      owner,
      sort: sort === "impact" ? undefined : sort,
      per: per === 25 ? undefined : String(per),
      ...patch,
    };
    const p = new URLSearchParams(Object.entries(next).filter(([, v]) => v) as [string, string][]);
    return `/exceptions${p.size ? `?${p}` : ""}`;
  };

  // Filters other than severity, so the tab counts follow the kind/owner filter.
  const base = all.filter((e) => (!kind || e.kind === kind) && (!owner || (owner === "none" ? !e.owner : e.owner === owner)));
  const tabCount = (s: (typeof SEVERITIES)[number]) => (s === "all" ? base.length : base.filter((e) => e.severity === s).length);
  const time = (e: ExceptionItem) => (e.occurred_at ? new Date(e.occurred_at).getTime() : 0);
  const rows = base
    .filter((e) => severity === "all" || e.severity === severity)
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      if (sort === "newest") return time(b.e) - time(a.e) || a.i - b.i;
      if (sort === "oldest") return (time(a.e) || Infinity) - (time(b.e) || Infinity) || a.i - b.i;
      return RANK[a.e.severity]! - RANK[b.e.severity]! || a.i - b.i;
    })
    .map((r) => r.e);
  const pages = Math.max(1, Math.ceil(rows.length / per));
  const page = Math.min(pages, Math.max(1, Number(sp.page) || 1));
  const shown = rows.slice((page - 1) * per, page * per);
  const today = fmtDate(new Date().toISOString(), tz);
  const filtered = Boolean(kind || owner);
  const scopeWord = severity === "all" ? "open exceptions" : `${severity} exceptions`;

  return (
    <>
      <Topbar breadcrumb="Operations / Exceptions" title="Exceptions" />

      <div className="mb-6">
        <KpiStrip>
          {[
            <Kpi
              key="open"
              label="Open exceptions"
              value={fmtInt(c.all)}
              compare={{ chip: c.critical ? `${c.critical} critical` : undefined, tone: "bad", text: unowned ? `${unowned} need an owner` : "All have an owner" }}
            />,
            <Kpi key="failed" label="Failed deliveries" value={fmtInt(k.failed_delivery ?? 0)} href={href({ kind: "failed_delivery", page: undefined })} compare={{ text: "Need a redelivery" }} />,
            <Kpi
              key="late"
              label="Running late"
              value={fmtInt(k.late ?? 0)}
              href={href({ kind: "late", page: undefined })}
              compare={{ chip: data.late_minutes_total ? `${fmtInt(data.late_minutes_total)} min` : undefined, tone: "warn", text: "Behind plan, in total" }}
            />,
            <Kpi key="risk" label="Freight at risk" value={fmtMoney(Number(data.value_at_risk), Number(data.value_at_risk) >= 10000)} compare={{ text: "Charges on failed and late loads" }} />,
            <Kpi
              key="stores"
              label="Stores and returns"
              value={fmtInt((k.store_sync ?? 0) + (k.tracking_update ?? 0) + (k.return_request ?? 0))}
              compare={{ text: "Sync, tracking and return requests" }}
            />,
            <Kpi key="fleet" label="Fleet and papers" value={fmtInt((k.vehicle ?? 0) + (k.driver_document ?? 0))} compare={{ text: "Vehicles and driver documents" }} />,
          ]}
        </KpiStrip>
      </div>

      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-line">
        <nav className="scrollbar-none flex min-w-0 items-end gap-6 overflow-x-auto" aria-label="Severity">
          {SEVERITIES.map((s) => (
            <SeverityTab
              key={s}
              href={href({ severity: s === "all" ? undefined : s, page: undefined })}
              active={severity === s}
              label={s === "all" ? "Open" : s[0]!.toUpperCase() + s.slice(1)}
              count={filtered ? tabCount(s) : c[s]}
            />
          ))}
        </nav>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          {filtered && (
            <Link href={href({ kind: undefined, owner: undefined, page: undefined })} className="px-2 text-[12px] text-muted hover:text-ink">
              Clear filters
            </Link>
          )}
          <FilterChip
            label="Type"
            value={kind ? KIND[kind]! : "All"}
            align="right"
            options={[
              { label: "All types", href: href({ kind: undefined, page: undefined }), active: !kind, count: c.all },
              ...Object.entries(KIND)
                .filter(([id]) => (k[id] ?? 0) > 0)
                .map(([id, l]) => ({ label: l, href: href({ kind: id, page: undefined }), active: kind === id, count: k[id] })),
            ]}
          />
          <FilterChip
            label="Owner"
            value={owner === "none" ? "Unassigned" : owner ? shortName(owner) : "Anyone"}
            align="right"
            options={[
              { label: "Anyone", href: href({ owner: undefined, page: undefined }), active: !owner },
              { label: "No owner", href: href({ owner: "none", page: undefined }), active: owner === "none", count: unowned },
              ...owners.map((o) => ({ label: o, href: href({ owner: o, page: undefined }), active: owner === o, count: all.filter((e) => e.owner === o).length })),
            ]}
          />
          <FilterChip
            label="Sort"
            value={SORTS.find((s) => s.v === sort)!.label}
            align="right"
            options={SORTS.map((s) => ({ label: s.label, href: href({ sort: s.v === "impact" ? undefined : s.v, page: undefined }), active: sort === s.v }))}
          />
        </div>
      </div>

      <div className="overflow-hidden rounded-3xl border border-line bg-white">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[960px] text-left text-[13px]">
            <thead>
              <tr className="eyebrow h-10 bg-[#f6f6f4]">
                <th className="w-[130px] pr-2 pl-4 font-medium">Severity</th>
                <th className="w-[96px] px-2 font-medium">Time</th>
                <th className="w-[110px] px-2 font-medium">Ref</th>
                <th className="px-2 font-medium">Exception</th>
                <th className="w-[22%] px-2 font-medium">Impact</th>
                <th className="w-[170px] px-2 font-medium">Owner</th>
                <th className="w-[72px] pr-4 pl-2" />
              </tr>
            </thead>
            <tbody>
              {shown.map((e) => {
                const sameDay = e.occurred_at && fmtDate(e.occurred_at, tz) === today;
                return (
                  <RowLink key={e.id} href={e.href} className="h-15 border-t border-line transition-colors hover:bg-[#fafafb]">
                    <td className="py-2.5 pr-2 pl-4">
                      <SeverityBadge severity={e.severity} />
                    </td>
                    <td className="num px-2 py-2.5 text-[12px] font-medium whitespace-nowrap text-ink-2">
                      {e.occurred_at ? (sameDay ? fmtTime(e.occurred_at, tz) : fmtDate(e.occurred_at, tz)) : "—"}
                    </td>
                    <td className="num px-2 py-2.5 text-[12px] font-medium whitespace-nowrap">{e.ref}</td>
                    <td className="max-w-0 px-2 py-2.5">
                      <Link href={e.href} className="block truncate font-medium hover:underline" title={e.title}>
                        {e.title}
                      </Link>
                      <p className="truncate text-[12px] text-muted" title={e.detail}>
                        {KIND[e.kind]} · {e.detail}
                      </p>
                    </td>
                    <td className={clsx("max-w-0 truncate px-2 py-2.5", IMPACT_CLASS[e.severity])} title={e.impact}>
                      {e.impact}
                    </td>
                    <td className="px-2 py-2.5">
                      {e.owner ? (
                        <span className="flex items-center gap-2 text-[13px] font-medium" title={e.owner}>
                          <Avatar name={e.owner} size={22} /> {shortName(e.owner)}
                        </span>
                      ) : (
                        <span className="inline-flex h-[22px] items-center rounded-full bg-panel-2 px-2 text-[12px] font-medium text-muted">No owner</span>
                      )}
                    </td>
                    <td className="py-2.5 pr-4 pl-2 text-right">
                      <Link href={e.href} aria-label={`Open ${e.ref}`} className="inline-flex items-center gap-1 text-[12px] font-medium text-brand hover:underline">
                        Open <ArrowRight size={13} />
                      </Link>
                    </td>
                  </RowLink>
                );
              })}
              {shown.length === 0 && (
                <tr className="border-t border-line">
                  <td colSpan={7} className="py-14 text-center text-muted">
                    Nothing needs attention here.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-[12px] text-muted">
          <span>
            Showing{" "}
            <span className="num font-medium text-ink">
              {rows.length ? (page - 1) * per + 1 : 0}–{Math.min(page * per, rows.length)}
            </span>{" "}
            of {fmtInt(rows.length)} {scopeWord}
          </span>
          <nav className="flex items-center gap-1" aria-label="Pages">
            {page > 1 ? (
              <Link href={href({ page: String(page - 1) })} aria-label="Previous page" className="rounded-md p-1 hover:bg-panel hover:text-ink">
                <ChevronLeft size={15} />
              </Link>
            ) : (
              <span className="p-1 text-faint">
                <ChevronLeft size={15} />
              </span>
            )}
            {pageList(page, pages).map((p, n) =>
              p === "…" ? (
                <span key={`gap-${n}`} className="px-1">
                  …
                </span>
              ) : (
                <Link
                  key={p}
                  href={href({ page: p === 1 ? undefined : String(p) })}
                  aria-current={p === page ? "page" : undefined}
                  className={clsx("num min-w-7 rounded-md px-2 py-1 text-center", p === page ? "bg-ink font-medium text-white" : "hover:bg-panel hover:text-ink")}
                >
                  {p}
                </Link>
              ),
            )}
            {page < pages ? (
              <Link href={href({ page: String(page + 1) })} aria-label="Next page" className="rounded-md p-1 hover:bg-panel hover:text-ink">
                <ChevronRight size={15} />
              </Link>
            ) : (
              <span className="p-1 text-faint">
                <ChevronRight size={15} />
              </span>
            )}
          </nav>
          <FilterChip
            label="Rows"
            value={String(per)}
            align="right"
            up
            options={SIZES.map((s) => ({ label: `${s} rows`, href: href({ per: s === "25" ? undefined : s, page: undefined }), active: String(per) === s }))}
          />
        </div>
      </div>
    </>
  );
}
