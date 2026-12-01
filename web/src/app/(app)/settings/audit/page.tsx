import clsx from "clsx";
import { Bot, Download, Lock, Search, ShieldCheck, Store, Zap } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Avatar, Pill } from "@/components/ui";
import { api, getMe, type AuditPage, type Me } from "@/lib/api";
import { fmtDateWith, fmtInt } from "@/lib/format";
import { isAdmin } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Audit logs" };

const PER_PAGE = 25;
const DAYS = [
  { v: "1", label: "Today" },
  { v: "7", label: "7 days" },
  { v: "30", label: "30 days" },
  { v: "90", label: "90 days" },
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
  { v: "customers", label: "Customers" },
  { v: "documents", label: "Documents" },
  { v: "ai", label: "AI" },
  { v: "integrations", label: "Integrations" },
  { v: "settings", label: "Settings" },
  { v: "security", label: "Sign-in & security" },
];

function ActorIcon({ kind, name }: { kind: string; name: string }) {
  if (kind === "person") return <Avatar name={name} size={30} />;
  const map = {
    agent: { icon: <Bot size={15} />, cls: "bg-brand text-white" },
    customer: { icon: <Store size={15} />, cls: "bg-[#16a34a] text-white" },
    system: { icon: <Zap size={15} />, cls: "bg-panel-2 text-ink-2" },
  } as const;
  const m = map[kind as keyof typeof map] ?? map.system;
  return <span className={clsx("flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full", m.cls)}>{m.icon}</span>;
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
    return <p className="rounded-3xl bg-panel p-8 text-center text-[14px] text-muted">Only owners and admins can see the audit log.</p>;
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
      <div className="mb-5 flex items-start justify-between gap-4">
        <div>
          <h2 className="text-[20px] font-medium tracking-[-0.01em]">Audit logs</h2>
          <p className="text-[14px] text-muted">Every change made by people, agents, customers and the system: who, what and when. Entries can&apos;t be edited.</p>
        </div>
        <a href={`/api/audit/export?${exportQs}`} className="inline-flex h-11 shrink-0 items-center gap-2 rounded-full border border-line-strong bg-white px-5 text-[14.5px] font-medium hover:bg-panel">
          <Download size={16} /> Export CSV
        </a>
      </div>

      <div className="mb-5 grid grid-cols-4 gap-3">
        {[
          { label: "Events today", value: log.today },
          { label: "By AI agents today", value: log.today_by_agents },
          { label: "By people today", value: log.today_by_people },
          { label: "This month", value: log.month },
        ].map((s) => (
          <div key={s.label} className="rounded-2xl bg-panel p-4">
            <p className="text-[13px] text-muted">{s.label}</p>
            <p className="num mt-1 text-[26px] tracking-[-0.02em]">{fmtInt(s.value)}</p>
          </div>
        ))}
      </div>

      <div className="mb-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <nav className="flex h-10 items-center rounded-full bg-panel p-1 text-[13.5px]" aria-label="Date range">
            {DAYS.map((d) => (
              <Link key={d.v} href={href({ days: d.v, page: undefined })} className={clsx("rounded-full px-3.5 py-1.5", days === d.v ? "bg-white font-medium shadow-card" : "text-muted hover:text-ink")}>
                {d.label}
              </Link>
            ))}
          </nav>
          <nav className="flex h-10 items-center rounded-full bg-panel p-1 text-[13.5px]" aria-label="Actor">
            {ACTORS.map((a) => (
              <Link key={a.v} href={href({ actor: a.v || undefined, page: undefined })} className={clsx("rounded-full px-3.5 py-1.5", (sp.actor ?? "") === a.v ? "bg-white font-medium shadow-card" : "text-muted hover:text-ink")}>
                {a.label}
              </Link>
            ))}
          </nav>
          <form action="/settings/audit" className="relative ml-auto">
            <input type="hidden" name="days" value={days} />
            {sp.actor && <input type="hidden" name="actor" value={sp.actor} />}
            {sp.category && <input type="hidden" name="category" value={sp.category} />}
            <Search size={15} className="absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" />
            <input name="q" defaultValue={sp.q} maxLength={80} placeholder="Search actor or action" className="h-10 w-[240px] rounded-full border border-line bg-white pr-4 pl-9 text-[14px] outline-none focus:border-brand" />
          </form>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {CATEGORIES.map((c) => (
            <Link
              key={c.v}
              href={href({ category: c.v || undefined, page: undefined })}
              className={clsx("rounded-full px-3 py-1.5 text-[13px]", (sp.category ?? "") === c.v ? "bg-ink font-medium text-white" : "bg-panel text-ink-2 hover:bg-panel-2")}
            >
              {c.label}
            </Link>
          ))}
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl bg-white shadow-card">
        <table className="w-full text-left text-[14px]">
          <thead>
            <tr className="eyebrow border-b border-line">
              <th className="w-[130px] py-3 pl-4 font-medium">Time</th>
              <th className="py-3 font-medium">Actor</th>
              <th className="py-3 font-medium">Action</th>
              <th className="py-3 font-medium">Target</th>
              <th className="py-3 pr-4 font-medium">Source</th>
            </tr>
          </thead>
          <tbody>
            {log.items.map((i) => (
              <tr key={i.id} className="border-b border-line last:border-0">
                <td className="num py-3 pl-4 text-[13px] whitespace-nowrap text-muted">
                  {fmtDateWith(i.at, tz, { month: "short", day: "numeric" })} · {fmtDateWith(i.at, tz, { hour: "numeric", minute: "2-digit" })}
                </td>
                <td className="py-3">
                  <span className="flex items-center gap-2.5">
                    <ActorIcon kind={i.actor_kind} name={i.actor_name} />
                    <span className="leading-tight">
                      <span className="block font-medium">{i.actor_name}</span>
                      <span className="text-[12px] text-muted">{{ person: "Person", agent: "AI agent", customer: "Customer", system: "System" }[i.actor_kind] ?? i.actor_kind}</span>
                    </span>
                  </span>
                </td>
                <td className="py-3">
                  {i.action}
                  {i.category === "security" && <ShieldCheck size={13} className="ml-1.5 inline text-muted" />}
                </td>
                <td className="max-w-[260px] truncate py-3 text-ink-2" title={i.target}>
                  {i.target || "—"}
                </td>
                <td className="py-3 pr-4">{i.source ? <Pill tone="neutral">{i.source}</Pill> : <span className="text-muted">—</span>}</td>
              </tr>
            ))}
            {log.items.length === 0 && (
              <tr>
                <td colSpan={5} className="py-10 text-center text-muted">
                  Nothing matches these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-4 flex items-center justify-between text-[13.5px] text-muted">
        <span className="flex items-center gap-1.5">
          <Lock size={13} /> Showing {log.total ? (page - 1) * PER_PAGE + 1 : 0}–{Math.min(page * PER_PAGE, log.total)} of {fmtInt(log.total)} events
        </span>
        <span className="flex items-center gap-1">
          {page > 1 && (
            <Link href={href({ page: String(page - 1) })} className="rounded-full px-3 py-1.5 hover:bg-panel hover:text-ink">
              Previous
            </Link>
          )}
          <span className="px-2">
            Page {page} of {pages}
          </span>
          {page < pages && (
            <Link href={href({ page: String(page + 1) })} className="rounded-full px-3 py-1.5 font-medium text-ink hover:bg-panel">
              Next
            </Link>
          )}
        </span>
      </div>
    </>
  );
}
