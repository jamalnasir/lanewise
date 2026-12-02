import clsx from "clsx";
import { Bot, ChevronLeft, ChevronRight, Download, FileText, Lock, Search, ShieldCheck, Store, Zap } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { FilterChip } from "@/components/settings/FilterChip";
import { SettingsActions } from "@/components/settings/SettingsTopbar";
import { SettingsHeader, tableFrame, theadRow } from "@/components/settings/ui";
import { AgentOrb, Avatar, buttonClass, Pill } from "@/components/ui";
import { api, getMe, type AuditPage, type Me } from "@/lib/api";
import { fmtDateWith, fmtInt } from "@/lib/format";
import { isAdmin } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Audit logs" };

const PER_PAGE = 25;
const DAYS = [
  { v: "1", label: "Today" },
  { v: "7", label: "Last 7 days" },
  { v: "30", label: "Last 30 days" },
  { v: "90", label: "Last 90 days" },
  { v: "0", label: "All time" },
];
const ACTORS = [
  { v: "", label: "Everyone" },
  { v: "person", label: "People" },
  { v: "agent", label: "AI agents" },
  { v: "customer", label: "Customers" },
  { v: "system", label: "System" },
];
const CATEGORIES = [
  { v: "", label: "All changes" },
  { v: "shipments", label: "Shipments" },
  { v: "dispatch", label: "Dispatch" },
  { v: "fleet", label: "Fleet" },
  { v: "warehouse", label: "Warehouse" },
  { v: "customers", label: "Customers" },
  { v: "documents", label: "Documents" },
  { v: "ai", label: "AI" },
  { v: "integrations", label: "Integrations" },
  { v: "settings", label: "Settings" },
  { v: "security", label: "Sign-in & security" },
];

function ActorIcon({ kind, name }: { kind: string; name: string }) {
  if (kind === "person") return <Avatar name={name} size={24} />;
  if (kind === "agent") return <AgentOrb size={24} />;
  const map = {
    agent: { icon: <Bot size={15} />, cls: "bg-brand text-white" },
    customer: { icon: <Store size={15} />, cls: "bg-[#16a34a] text-white" },
    system: { icon: <Zap size={15} />, cls: "bg-panel-2 text-ink-2" },
  } as const;
  const m = map[kind as keyof typeof map] ?? map.system;
  return <span className={clsx("flex h-6 w-6 shrink-0 items-center justify-center rounded-full [&>svg]:h-3.5 [&>svg]:w-3.5", m.cls)}>{m.icon}</span>;
}

const actorKind = (k: string) => ({ person: "Person", agent: "AI agent", customer: "Customer", system: "System" })[k] ?? k;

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

type SP = { days?: string; actor?: string; category?: string; q?: string; page?: string };

export default async function AuditPageRoute({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  let me: Me;
  try {
    me = await getMe();
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  if (!isAdmin(me.role)) {
    return <p className="rounded-3xl bg-panel p-8 text-center text-[13px] text-muted">Only owners and admins can see the audit log.</p>;
  }
  const days = DAYS.some((d) => d.v === sp.days) ? sp.days! : "7";
  const page = Math.max(1, Number(sp.page) || 1);
  const filters = { days: Number(days), actor: sp.actor || undefined, category: sp.category || undefined, q: sp.q?.trim() || undefined };
  let log: AuditPage;
  try {
    log = await api.audit({ ...filters, limit: PER_PAGE, offset: (page - 1) * PER_PAGE });
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  const href = (patch: Partial<SP>) => {
    const next: SP = { days, actor: sp.actor, category: sp.category, q: sp.q, ...patch };
    const p = new URLSearchParams(Object.entries(next).filter(([, v]) => v) as [string, string][]);
    return `/settings/audit?${p}`;
  };
  const pages = Math.max(1, Math.ceil(log.total / PER_PAGE));
  const exportQs = new URLSearchParams(
    Object.entries({ days, actor: sp.actor, category: sp.category, q: sp.q }).filter(([, v]) => v) as [string, string][],
  );

  return (
    <>
      <SettingsActions>
        <a href={`/api/audit/export?${exportQs}`} className={buttonClass("primary", "md", "h-10")}>
          <Download size={16} /> Export CSV
        </a>
      </SettingsActions>
      <SettingsHeader
        title="Audit logs"
        subtitle="Every change made by people, agents, customers and the system: who, what and when. Entries can't be edited."
        badges={
          <>
            <Pill tone="neutral" icon={<FileText size={13} />}>
              {fmtInt(log.month)} events this month
            </Pill>
            <Pill tone="ok" icon={<ShieldCheck size={13} />}>
              Can&apos;t be edited
            </Pill>
          </>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <FilterChip
          label="Date"
          value={DAYS.find((d) => d.v === days)!.label}
          current={days}
          options={DAYS.map((d) => ({ label: d.label, href: href({ days: d.v, page: undefined }), active: d.v === days }))}
        />
        <FilterChip
          label="Actor"
          value={ACTORS.find((a) => a.v === (sp.actor ?? ""))?.label ?? "Everyone"}
          current={sp.actor ?? ""}
          options={ACTORS.map((a) => ({ label: a.label, href: href({ actor: a.v || undefined, page: undefined }), active: (sp.actor ?? "") === a.v }))}
        />
        <FilterChip
          label="Type"
          value={CATEGORIES.find((c) => c.v === (sp.category ?? ""))?.label ?? "All changes"}
          current={sp.category ?? ""}
          options={CATEGORIES.map((c) => ({ label: c.label, href: href({ category: c.v || undefined, page: undefined }), active: (sp.category ?? "") === c.v }))}
        />
        <form action="/settings/audit" className="relative" role="search">
          <input type="hidden" name="days" value={days} />
          {sp.actor && <input type="hidden" name="actor" value={sp.actor} />}
          {sp.category && <input type="hidden" name="category" value={sp.category} />}
          <Search size={14} className="absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
          <input
            name="q"
            defaultValue={sp.q}
            maxLength={80}
            placeholder="Search actor or action"
            aria-label="Search the audit log"
            className="h-8 w-[220px] rounded-full bg-panel pr-3 pl-8 text-[12px] outline-none placeholder:text-faint focus:bg-white focus:ring-2 focus:ring-brand-200"
          />
        </form>
        {(sp.actor || sp.category || sp.q) && (
          <Link href={href({ actor: undefined, category: undefined, q: undefined, page: undefined })} className="px-2 text-[12px] text-muted hover:text-ink">
            Clear filters
          </Link>
        )}
        <p className="num ml-auto flex flex-wrap items-center gap-x-3 text-[12px]">
          <span>
            <span className="font-medium">{fmtInt(log.today)}</span> <span className="text-muted">events today</span>
          </span>
          <Link href={href({ days: "1", actor: "agent", page: undefined })} className="hover:underline">
            <span className="font-medium text-brand">{fmtInt(log.today_by_agents)}</span> <span className="text-muted">by agents</span>
          </Link>
          <Link href={href({ days: "1", actor: "person", page: undefined })} className="hover:underline">
            <span className="font-medium">{fmtInt(log.today_by_people)}</span> <span className="text-muted">by people</span>
          </Link>
        </p>
      </div>

      <div className={tableFrame}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-[13px]">
            <thead>
              <tr className={theadRow}>
                <th className="w-[120px] pl-4 font-medium">Time</th>
                <th className="w-[210px] font-medium">Actor</th>
                <th className="font-medium">Action</th>
                <th className="w-[26%] font-medium">Target</th>
                <th className="w-[150px] pr-4 font-medium">Source</th>
              </tr>
            </thead>
            <tbody>
              {log.items.map((i) => (
                <tr key={i.id} className="h-12 border-b border-line last:border-0 hover:bg-[#fafafb]">
                  <td className="num pl-4 text-[12px] whitespace-nowrap text-ink-2">
                    {days === "1" ? "" : `${fmtDateWith(i.at, tz, { month: "short", day: "numeric" })} · `}
                    {fmtDateWith(i.at, tz, { hour: "numeric", minute: "2-digit" })}
                  </td>
                  <td className="max-w-0 pr-3">
                    <span className="flex items-center gap-2" title={actorKind(i.actor_kind)}>
                      <ActorIcon kind={i.actor_kind} name={i.actor_name} />
                      <span className={clsx("truncate", i.actor_kind === "agent" ? "font-medium text-brand" : "font-medium")}>{i.actor_name}</span>
                    </span>
                  </td>
                  <td className="max-w-0 pr-3">
                    <span className="block truncate" title={i.action}>
                      {i.action}
                      {i.category === "security" && <ShieldCheck size={13} className="ml-1.5 inline text-muted" />}
                    </span>
                  </td>
                  <td className="max-w-0 pr-3 text-ink-2">
                    <span className="block truncate" title={i.target}>
                      {i.target || "—"}
                    </span>
                  </td>
                  <td className="max-w-0 pr-4 text-[12px] text-muted">
                    <span className="block truncate" title={i.source}>
                      {i.source || "—"}
                    </span>
                  </td>
                </tr>
              ))}
              {log.items.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-muted">
                    Nothing matches these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-panel px-4 py-2.5 text-[12px] text-muted">
          <span className="flex items-center gap-1.5">
            <Lock size={12} /> Showing{" "}
            <span className="num font-medium text-ink">
              {log.total ? (page - 1) * PER_PAGE + 1 : 0}–{Math.min(page * PER_PAGE, log.total)}
            </span>{" "}
            of {fmtInt(log.total)} events
          </span>
          <nav className="flex items-center gap-1" aria-label="Pages">
            {page > 1 ? (
              <Link href={href({ page: String(page - 1) })} aria-label="Previous page" className="rounded-md p-1 hover:bg-white hover:text-ink">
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
                  className={clsx("num min-w-7 rounded-md px-2 py-1 text-center", p === page ? "bg-ink font-medium text-white" : "hover:bg-white hover:text-ink")}
                >
                  {p}
                </Link>
              ),
            )}
            {page < pages ? (
              <Link href={href({ page: String(page + 1) })} aria-label="Next page" className="rounded-md p-1 hover:bg-white hover:text-ink">
                <ChevronRight size={15} />
              </Link>
            ) : (
              <span className="p-1 text-faint">
                <ChevronRight size={15} />
              </span>
            )}
          </nav>
        </div>
      </div>
    </>
  );
}
