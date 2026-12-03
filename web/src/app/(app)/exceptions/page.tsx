import clsx from "clsx";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { FilterChip } from "@/components/exceptions/FilterChip";
import { RecommendationCell } from "@/components/exceptions/RecommendationCell";
import { RowLink } from "@/components/exceptions/RowLink";
import { RulesButton } from "@/components/exceptions/RulesDialog";
import { LogExceptionButton, type LoadOption } from "@/components/exceptions/LogExceptionDialog";
import { ResolveButton } from "@/components/exceptions/ResolveButton";
import { SeverityBadge } from "@/components/exceptions/SeverityBadge";
import { Kpi, KpiStrip } from "@/components/home/HomeWidgets";
import { SearchBox, Topbar } from "@/components/shell/Topbar";
import { AgentOrb, Avatar } from "@/components/ui";
import { api, getMe, type ExceptionItem, type ExceptionRules, type ExceptionsPage, type ResolvedException } from "@/lib/api";
import { fmtDate, fmtInt, fmtMoney, fmtTime, fmtWindow } from "@/lib/format";
import { canOperate } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Exceptions" };

const requestTime = () => Date.now();

const SEVERITIES = ["all", "critical", "high", "medium", "low"] as const;
const TABS = [...SEVERITIES, "resolved"] as const;
type Tab = (typeof TABS)[number];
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
  reported: "Logged",
  temperature: "Temperature",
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
const STATUS: Record<string, { label: string; cls: string }> = {
  needs_approval: { label: "Needs approval", cls: "bg-warn-bg text-warn" },
  in_progress: { label: "In progress", cls: "bg-brand-50 text-brand" },
  auto_resolving: { label: "Auto‑resolving", cls: "bg-brand-50 text-brand" },
  monitoring: { label: "Monitoring", cls: "bg-panel-2 text-ink-2" },
  open: { label: "Open", cls: "border border-line-strong text-ink-2" },
  resolved: { label: "Resolved", cls: "bg-ok-bg text-ok" },
  auto_resolved: { label: "Auto‑resolved", cls: "bg-ok-bg text-ok" },
};

type SP = { severity?: string; kind?: string; owner?: string; sort?: string; page?: string; per?: string };

/** "Priya Natarajan" → "Priya N." */
const shortName = (n: string) => {
  const [first, ...rest] = n.trim().split(/\s+/);
  return rest.length ? `${first} ${rest[rest.length - 1]![0]}.` : (first ?? n);
};

/** 42 → "42m", 135 → "2h 15m". */
const fmtSpan = (min: number) => {
  const m = Math.round(min);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
};

const ago = (iso: string, now: number) => {
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.floor(m / 60)} h ago`;
  return `${Math.floor(m / 1440)} d ago`;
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

function StatusChip({ status }: { status: string }) {
  const s = STATUS[status] ?? STATUS.open!;
  return <span className={clsx("inline-flex h-[22px] items-center rounded-full px-2 text-[12px] font-medium whitespace-nowrap", s.cls)}>{s.label}</span>;
}

function Owner({ name }: { name: string }) {
  return name ? (
    <span className="flex items-center gap-2 text-[13px] font-medium" title={name}>
      <Avatar name={name} size={22} /> <span className="truncate">{shortName(name)}</span>
    </span>
  ) : (
    <span className="inline-flex h-[22px] items-center rounded-full bg-panel-2 px-2 text-[12px] font-medium text-muted">No owner</span>
  );
}

/** The line under the impact: the promised window for shipments, else nothing. */
function impactNote(e: ExceptionItem, tz: string) {
  if (e.window_start && e.window_end) return `Window ${fmtWindow(e.window_start, e.window_end, tz)}`;
  if (e.value != null && Number(e.value) > 0) return `${fmtMoney(Number(e.value))} charge`;
  return "";
}

export default async function ExceptionsRoute({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  const tab: Tab = TABS.find((s) => s === sp.severity) ?? "all";
  const severity = tab === "resolved" ? "all" : tab;
  const kind = sp.kind && sp.kind in KIND ? sp.kind : undefined;
  const sort = SORTS.find((s) => s.v === sp.sort)?.v ?? "impact";
  const per = SIZES.includes(sp.per ?? "") ? Number(sp.per) : 10;
  let data: ExceptionsPage;
  let canAct = false;
  let rules: ExceptionRules | null = null;
  let loads: LoadOption[] = [];
  try {
    // Always the full list: the KPIs, owner counts and kind filter need every item.
    const [d, me, r, l] = await Promise.all([
      api.exceptions({ tz }),
      getMe(),
      api.exceptionRules().catch(() => null),
      api.shipments({ view: "active", limit: 200 }).catch(() => null),
    ]);
    data = d;
    rules = r;
    loads = (l?.items ?? []).map((x) => ({ id: x.id, number: x.number, customer: x.customer_name, status: x.status }));
    canAct = canOperate(me.role);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Operations / Exceptions" title="Exceptions" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const now = requestTime();
  const c = data.counts;
  const k = data.by_kind;
  const sum = data.summary;
  const all = data.items;
  const resolved = data.resolved ?? [];
  const owners = [...new Set(all.map((e) => e.owner).filter(Boolean))].sort();
  const owner = sp.owner === "none" || (sp.owner && owners.includes(sp.owner)) ? sp.owner : undefined;
  const unowned = all.filter((e) => !e.owner).length;

  const href = (patch: Partial<SP>) => {
    const next: SP = {
      severity: tab === "all" ? undefined : tab,
      kind,
      owner,
      sort: sort === "impact" ? undefined : sort,
      per: per === 10 ? undefined : String(per),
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
  const total = tab === "resolved" ? resolved.length : rows.length;
  const pages = Math.max(1, Math.ceil(total / per));
  const page = Math.min(pages, Math.max(1, Number(sp.page) || 1));
  const shown = rows.slice((page - 1) * per, page * per);
  const shownResolved: ResolvedException[] = resolved.slice((page - 1) * per, page * per);
  const today = fmtDate(new Date(now).toISOString(), tz);
  const filtered = Boolean(kind || owner);
  const scopeWord = tab === "resolved" ? "resolved today" : tab === "all" ? "open exceptions" : `${tab} exceptions`;
  const when = (iso: string | null | undefined) => (iso ? (fmtDate(iso, tz) === today ? fmtTime(iso, tz) : fmtDate(iso, tz)) : "—");

  const autoDelta = sum ? sum.auto_resolved_today - sum.auto_resolved_yesterday : 0;
  const avg = sum?.avg_resolve_minutes;
  const avg7 = sum?.avg_resolve_minutes_7d;
  const avgDelta = avg != null && avg7 != null ? Math.round(avg - avg7) : null;
  const awaiting = sum?.awaiting_approval ?? 0;

  return (
    <>
      <Topbar
        breadcrumb="Operations / Exceptions"
        title="Exceptions"
        actions={
          <>
            <SearchBox />
            <Link
              href="/agents/exception"
              className="flex h-10 items-center gap-2 rounded-full bg-brand-50 pr-4 pl-2 text-[12px] font-medium hover:bg-brand-100"
              title="Open the Exception agent"
            >
              <AgentOrb size={26} />
              <span className="num">Monitoring {fmtInt(data.monitoring ?? 0)}</span>
              <span aria-hidden className="h-3 w-px bg-brand-200" />
              <span className="num text-brand-600">
                {awaiting} approval{awaiting === 1 ? "" : "s"}
              </span>
            </Link>
            {rules && <RulesButton data={rules} canWrite={canAct} />}
            {canAct && <LogExceptionButton loads={loads} />}
          </>
        }
      />

      <div className="mb-6">
        <KpiStrip>
          {[
            <Kpi
              key="open"
              label="Open exceptions"
              value={fmtInt(c.all)}
              compare={{ chip: c.critical ? `${c.critical} critical` : undefined, tone: "bad", text: unowned ? `${unowned} need an owner` : "All have an owner" }}
            />,
            <Kpi
              key="auto"
              label="Auto‑resolved today"
              value={fmtInt(sum?.auto_resolved_today ?? 0)}
              href="/agents/activity"
              compare={{
                chip: autoDelta ? `${autoDelta > 0 ? "+" : "−"}${Math.abs(autoDelta)}` : undefined,
                tone: autoDelta > 0 ? "lime" : "neutral",
                title: `${sum?.auto_resolved_yesterday ?? 0} yesterday`,
                text: "by the agents, no approval needed",
              }}
            />,
            <Kpi
              key="avg"
              label="Avg time to resolve"
              value={avg != null ? fmtSpan(avg) : "—"}
              compare={{
                chip: avgDelta ? `${avgDelta > 0 ? "+" : "−"}${fmtSpan(Math.abs(avgDelta))}` : undefined,
                tone: avgDelta != null && avgDelta < 0 ? "lime" : "warn",
                title: "Agent suggestions, from raised to decided",
                text: avg != null ? (avg7 != null ? `vs ${fmtSpan(avg7)} 7‑day average` : "agent suggestions today") : "Nothing decided yet today",
              }}
            />,
            <Kpi
              key="notified"
              label="Customers notified"
              value={fmtInt(sum?.customers_notified_today ?? 0)}
              href="/inbox"
              compare={{
                chip: sum?.customers_notified_by_ai ? `${sum.customers_notified_by_ai} by AI` : undefined,
                tone: "neutral",
                text: `${fmtInt(sum?.escalations_today ?? 0)} escalation${sum?.escalations_today === 1 ? "" : "s"} today`,
              }}
            />,
            <Kpi
              key="approval"
              label="Need your approval"
              value={fmtInt(awaiting)}
              href="/agents"
              compare={{
                chip: awaiting ? "AI drafted" : undefined,
                tone: "brandSolid",
                text: sum?.oldest_awaiting_at ? `oldest ${ago(sum.oldest_awaiting_at, now)}` : "Nothing waiting",
              }}
            />,
            <Kpi
              key="exposure"
              label="Cost exposure"
              value={fmtMoney(Number(data.value_at_risk), Number(data.value_at_risk) >= 10000)}
              compare={{ text: "Charges on failed and late loads" }}
            />,
          ]}
        </KpiStrip>
      </div>

      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-line">
        <nav className="scrollbar-none flex min-w-0 items-end gap-6 overflow-x-auto" aria-label="Severity">
          {SEVERITIES.map((s) => (
            <SeverityTab
              key={s}
              href={href({ severity: s === "all" ? undefined : s, page: undefined })}
              active={tab === s}
              label={s === "all" ? "Open" : s[0]!.toUpperCase() + s.slice(1)}
              count={filtered ? tabCount(s) : c[s]}
            />
          ))}
          <SeverityTab href={href({ severity: "resolved", page: undefined })} active={tab === "resolved"} label="Resolved today" count={resolved.length} />
        </nav>
        {tab !== "resolved" && (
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
        )}
      </div>

      <div className="overflow-hidden rounded-3xl border border-line bg-white">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] table-fixed text-left text-[13px]">
            <thead>
              <tr className="eyebrow h-10 bg-[#f6f6f4]">
                <th className="w-[120px] pr-2 pl-4 font-medium">Severity</th>
                <th className="w-[84px] px-2 font-medium">Time</th>
                <th className="w-[104px] px-2 font-medium">{tab === "resolved" ? "Ref" : "Shipment"}</th>
                <th className="px-2 font-medium">Exception</th>
                <th className="w-[15%] px-2 font-medium">Impact</th>
                <th className="w-[24%] px-2 font-medium">AI recommendation</th>
                <th className="w-[130px] px-2 font-medium">Owner</th>
                <th className="w-[130px] pr-4 pl-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {tab !== "resolved" &&
                shown.map((e) => {
                  const note = impactNote(e, tz);
                  return (
                    <RowLink key={e.id} href={e.href} className="h-15 border-t border-line transition-colors hover:bg-[#fafafb]">
                      <td className="py-2.5 pr-2 pl-4">
                        <SeverityBadge severity={e.severity} />
                      </td>
                      <td className="num px-2 py-2.5 text-[12px] font-medium whitespace-nowrap text-ink-2">{when(e.occurred_at)}</td>
                      <td className="num truncate px-2 py-2.5 text-[12px] font-medium whitespace-nowrap" title={e.ref}>
                        {e.ref}
                      </td>
                      <td className="px-2 py-2.5">
                        <Link href={e.href} className="block truncate font-medium hover:underline" title={e.title}>
                          {e.title}
                        </Link>
                        <p className="truncate text-[12px] text-muted" title={e.detail}>
                          {KIND[e.kind]} · {e.detail}
                        </p>
                      </td>
                      <td className="px-2 py-2.5">
                        <p className={clsx("truncate", IMPACT_CLASS[e.severity])} title={e.impact}>
                          {e.impact}
                        </p>
                        {note && <p className="num truncate text-[12px] text-muted">{note}</p>}
                      </td>
                      <td className="px-2 py-2.5">
                        {e.recommendation ? (
                          <RecommendationCell rec={e.recommendation} canAct={canAct} />
                        ) : e.reported_id ? (
                          <div className="text-[12px]">
                            <p className="text-muted">Logged by hand · no agent acts on it</p>
                            {canAct && <ResolveButton id={e.reported_id} label={e.ref} />}
                          </div>
                        ) : (
                          <span className="text-[12px] text-faint">No agent suggestion yet</span>
                        )}
                      </td>
                      <td className="px-2 py-2.5">
                        <Owner name={e.owner} />
                      </td>
                      <td className="py-2.5 pr-4 pl-2">
                        <StatusChip status={e.status ?? "open"} />
                      </td>
                    </RowLink>
                  );
                })}
              {tab === "resolved" &&
                shownResolved.map((r) => (
                  <RowLink key={r.id} href={r.href || `/agents/${r.agent}`} className="h-15 border-t border-line transition-colors hover:bg-[#fafafb]">
                    <td className="py-2.5 pr-2 pl-4">
                      <span className="inline-flex h-[22px] items-center gap-2 rounded-[6px] bg-ok-bg px-2 text-[11px] font-medium tracking-[0.055em] text-ok uppercase">
                        <span className="size-1.5 rounded-[2px] bg-ok" />
                        Resolved
                      </span>
                    </td>
                    <td className="num px-2 py-2.5 text-[12px] font-medium whitespace-nowrap text-ink-2">{fmtTime(r.resolved_at, tz)}</td>
                    <td className="num truncate px-2 py-2.5 text-[12px] font-medium whitespace-nowrap" title={r.ref}>
                      {r.ref || "—"}
                    </td>
                    <td className="truncate px-2 py-2.5 font-medium" title={r.title}>
                      {r.title}
                    </td>
                    <td className="truncate px-2 py-2.5 font-medium text-ok" title={r.impact}>
                      {r.impact || "—"}
                    </td>
                    <td className="px-2 py-2.5">
                      <Link
                        href={`/agents/${r.agent}`}
                        className="mb-1 inline-flex h-5 items-center gap-1.5 rounded-md bg-brand-50 pr-2 pl-1 text-[11px] font-medium text-brand hover:bg-brand-100"
                      >
                        <AgentOrb size={12} /> {r.agent_label}
                      </Link>
                      <p className="truncate text-[12px] text-muted">{r.automatic ? "Carried out under policy" : `Approved by ${r.resolved_by || "someone"}`}</p>
                    </td>
                    <td className="px-2 py-2.5">
                      {r.automatic ? (
                        <span className="flex items-center gap-2 text-[13px] font-medium">
                          <AgentOrb size={22} /> Agent
                        </span>
                      ) : (
                        <Owner name={r.resolved_by} />
                      )}
                    </td>
                    <td className="py-2.5 pr-4 pl-2">
                      <StatusChip status={r.automatic ? "auto_resolved" : "resolved"} />
                    </td>
                  </RowLink>
                ))}
              {total === 0 && (
                <tr className="border-t border-line">
                  <td colSpan={8} className="py-14 text-center text-muted">
                    {tab === "resolved" ? "No agent fixes approved yet today." : "Nothing needs attention here."}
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
              {total ? (page - 1) * per + 1 : 0}–{Math.min(page * per, total)}
            </span>{" "}
            of {fmtInt(total)} {scopeWord}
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
            options={SIZES.map((s) => ({ label: `${s} rows`, href: href({ per: s === "10" ? undefined : s, page: undefined }), active: String(per) === s }))}
          />
        </div>
      </div>
    </>
  );
}
