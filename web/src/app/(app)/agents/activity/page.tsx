import clsx from "clsx";
import { ChevronDown, ChevronLeft, ChevronRight, Download, Search } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { AgentOrb, Avatar } from "@/components/ui";
import { api, type AgentActivity } from "@/lib/api";
import { AGENT_LABELS, DECISIONS } from "@/lib/agents";
import { fmtDateWith, fmtInt } from "@/lib/format";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Agent activity" };

const DAYS = [
  { v: "1", label: "Today" },
  { v: "7", label: "Last 7 days" },
  { v: "30", label: "Last 30 days" },
];
const SIZES = ["25", "50", "100"];

// Result chip: a dot and a word, coloured by what happened.
const RESULT: Record<string, { label: string; cls: string; dot: string }> = {
  open: { label: "Pending approval", cls: "bg-[#fef3c7] text-[#b45309]", dot: "bg-[#f59e0b]" },
  approved: { label: "Done", cls: "bg-[#e7f6ec] text-ok", dot: "bg-ok" },
  dismissed: { label: "Dismissed", cls: "bg-panel-2 text-ink-2", dot: "bg-faint" },
  expired: { label: "Resolved on its own", cls: "bg-panel-2 text-muted", dot: "bg-faint" },
  failed: { label: "Failed", cls: "bg-bad-bg text-bad", dot: "bg-bad" },
};
const POSTED = { label: "Posted", cls: "bg-brand-50 text-brand", dot: "bg-brand" };
// Summary counts in the top-right, each in its own colour.
const COUNT_CLASS: Record<string, string> = {
  automatic: "text-ok",
  approved: "text-brand",
  dismissed: "text-ink-2",
  waiting: "text-[#d97706]",
  expired: "text-muted",
  failed: "text-bad",
};

type SP = { days?: string; agent?: string; decision?: string; q?: string; page?: string; per?: string };

/** A compact "Label Value ▾" chip that opens a list of links (no client JS needed). */
function FilterChip({ label, value, options, current }: { label: string; value: string; options: { label: string; href: string; active: boolean }[]; current: string }) {
  return (
    <details key={current} className="group relative">
      <summary className="flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-lg bg-panel px-3 text-[12px] select-none hover:bg-panel-2 [&::-webkit-details-marker]:hidden">
        <span className="text-muted">{label}</span>
        <span className="font-medium">{value}</span>
        <ChevronDown size={13} className="text-muted transition group-open:rotate-180" />
      </summary>
      <div className="absolute top-9 left-0 z-20 min-w-[180px] rounded-2xl bg-white p-1.5 shadow-pop">
        {options.map((o) => (
          <Link key={o.label} href={o.href} className={clsx("block rounded-xl px-3 py-2 text-[13px] hover:bg-panel", o.active && "font-medium text-brand")}>
            {o.label}
          </Link>
        ))}
      </div>
    </details>
  );
}

/** "Waiting for Marcus Webb" / "Approved by Sarah Lin" → the person's name, for the avatar. */
const personIn = (text: string) => /(?:for|by) ([A-Z][\w'-]+(?: [A-Z][\w'-]+)*)/.exec(text)?.[1] ?? null;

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

export default async function AgentActivityPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  const days = DAYS.some((d) => d.v === sp.days) ? sp.days! : "1";
  const per = SIZES.includes(sp.per ?? "") ? Number(sp.per) : 25;
  const page = Math.max(1, Number(sp.page) || 1);
  const agent = sp.agent && sp.agent in AGENT_LABELS ? sp.agent : undefined;
  const decision = DECISIONS.some((d) => d.id === sp.decision) ? sp.decision : undefined;
  const q = sp.q?.trim() || undefined;
  let log: AgentActivity;
  try {
    log = await api.agentActivity({ days: Number(days), agent, decision, q, tz, limit: per, offset: (page - 1) * per });
  } catch (e) {
    return (
      <>
        <Topbar back="/agents" breadcrumb="Insights / AI agents / Activity log" title="Activity log" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const href = (patch: Partial<SP>) => {
    const next: SP = { days: days === "1" ? undefined : days, agent, decision, q, per: per === 25 ? undefined : String(per), ...patch };
    const p = new URLSearchParams(Object.entries(next).filter(([, v]) => v) as [string, string][]);
    return `/agents/activity${p.size ? `?${p}` : ""}`;
  };
  const pages = Math.max(1, Math.ceil(log.total / per));
  const exportQs = new URLSearchParams(Object.entries({ days, agent, decision, q, tz }).filter(([, v]) => v) as [string, string][]);
  const periodWord = days === "1" ? "today" : `in the last ${days} days`;

  return (
    <>
      <Topbar
        back="/agents"
        breadcrumb="Insights / AI agents / Activity log"
        title="Activity log"
        actions={
          <>
            <form action="/agents/activity" className="relative" role="search">
              {days !== "1" && <input type="hidden" name="days" value={days} />}
              {agent && <input type="hidden" name="agent" value={agent} />}
              {decision && <input type="hidden" name="decision" value={decision} />}
              <Search size={15} className="absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" />
              <input
                name="q"
                defaultValue={q}
                maxLength={80}
                placeholder="Search actions or references"
                aria-label="Search the activity log"
                className="h-10 w-[240px] rounded-full bg-panel pr-4 pl-9 text-[13px] outline-none placeholder:text-faint focus:bg-white focus:ring-2 focus:ring-brand-200"
              />
            </form>
            <a href={`/api/agents/activity/export?${exportQs}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-line-strong bg-white px-4 text-[13px] font-medium hover:bg-panel">
              <Download size={15} /> Export CSV
            </a>
          </>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <FilterChip
          label="Date"
          value={DAYS.find((d) => d.v === days)!.label}
          current={days}
          options={DAYS.map((d) => ({ label: d.label, href: href({ days: d.v === "1" ? undefined : d.v, page: undefined }), active: d.v === days }))}
        />
        <FilterChip
          label="Agent"
          value={agent ? AGENT_LABELS[agent]! : `All ${Object.keys(AGENT_LABELS).length}`}
          current={agent ?? "all"}
          options={[
            { label: "All agents", href: href({ agent: undefined, page: undefined }), active: !agent },
            ...Object.entries(AGENT_LABELS).map(([id, l]) => ({ label: l, href: href({ agent: id, page: undefined }), active: agent === id })),
          ]}
        />
        <FilterChip
          label="Decision"
          value={decision ? DECISIONS.find((d) => d.id === decision)!.label : "Any"}
          current={decision ?? "any"}
          options={[
            { label: "Any", href: href({ decision: undefined, page: undefined }), active: !decision },
            ...DECISIONS.map((d) => ({ label: d.label, href: href({ decision: d.id, page: undefined }), active: decision === d.id })),
          ]}
        />
        {(agent || decision || q) && (
          <Link href={href({ agent: undefined, decision: undefined, q: undefined, page: undefined })} className="px-2 text-[12px] text-muted hover:text-ink">
            Clear filters
          </Link>
        )}
        <p className="num ml-auto flex flex-wrap items-center gap-x-3 text-[12px]">
          <span>
            <span className="font-medium">{fmtInt(log.counts.all)}</span> <span className="text-muted">actions</span>
          </span>
          {DECISIONS.filter((d) => log.counts[d.id] > 0).map((d) => (
            <Link key={d.id} href={href({ decision: d.id, page: undefined })} className="hover:underline">
              <span className={clsx("font-medium", COUNT_CLASS[d.id])}>{fmtInt(log.counts[d.id])}</span> <span className="text-muted">{d.label.toLowerCase()}</span>
            </Link>
          ))}
        </p>
      </div>

      <div className="overflow-hidden rounded-2xl border border-line">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[960px] text-left text-[13px]">
            <thead className="bg-panel">
              <tr className="eyebrow">
                <th className="w-[96px] py-2.5 pl-4 font-medium">Time</th>
                <th className="w-[150px] py-2.5 font-medium">Agent</th>
                <th className="w-[26%] py-2.5 font-medium">Action</th>
                <th className="py-2.5 font-medium">Reason</th>
                <th className="w-[200px] py-2.5 font-medium">Decision</th>
                <th className="w-[170px] py-2.5 pr-4 font-medium">Result</th>
              </tr>
            </thead>
            <tbody>
              {log.items.map((i) => {
                const person = i.decision === "automatic" ? null : personIn(i.decision_text);
                // Open but not waiting for anyone (information only): it's posted, not pending.
                const res = i.status === "open" && i.decision !== "waiting" ? POSTED : (RESULT[i.status] ?? RESULT.expired!);
                return (
                  <tr key={i.id} className="border-t border-line hover:bg-[#fafafb]">
                    <td className="num py-2.5 pl-4 text-[12px] whitespace-nowrap text-muted">
                      {days === "1" ? "" : `${fmtDateWith(i.at, tz, { month: "short", day: "numeric" })} · `}
                      {fmtDateWith(i.at, tz, { hour: "numeric", minute: "2-digit" })}
                    </td>
                    <td className="py-2.5 pr-3">
                      <span className="inline-flex items-center gap-1.5 rounded-md bg-brand-50 px-1.5 py-0.5 text-[12px] font-medium whitespace-nowrap text-brand">
                        <AgentOrb size={12} /> {i.agent_label}
                      </span>
                    </td>
                    <td className="max-w-0 py-2.5 pr-3">
                      <span className="block truncate font-medium" title={i.title}>
                        {i.title}
                      </span>
                      {i.ref &&
                        (i.href ? (
                          <Link href={i.href} className="font-mono text-[12px] text-muted hover:text-brand hover:underline">
                            {i.ref}
                          </Link>
                        ) : (
                          <span className="font-mono text-[12px] text-muted">{i.ref}</span>
                        ))}
                    </td>
                    <td className="max-w-0 py-2.5 pr-3 text-ink-2">
                      <span className="block truncate" title={i.body}>
                        {i.body.replace(/\s+/g, " ")}
                      </span>
                    </td>
                    <td className="max-w-0 py-2.5 pr-3">
                      <span className="flex items-center gap-2">
                        {person && <Avatar name={person} size={22} />}
                        <span className="truncate text-[12px]" title={i.decision_text}>
                          {i.decision_text}
                        </span>
                      </span>
                    </td>
                    <td className="py-2.5 pr-4">
                      <span className={clsx("inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[12px] font-medium whitespace-nowrap", res.cls)}>
                        <span className={clsx("h-1.5 w-1.5 rounded-full", res.dot)} /> {res.label}
                      </span>
                    </td>
                  </tr>
                );
              })}
              {log.items.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-muted">
                    Nothing matches these filters {periodWord}.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-panel px-4 py-2.5 text-[12px] text-muted">
          <span>
            Showing{" "}
            <span className="num font-medium text-ink">
              {log.total ? (page - 1) * per + 1 : 0}–{Math.min(page * per, log.total)}
            </span>{" "}
            of {fmtInt(log.total)} actions {periodWord}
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
          <FilterChip
            label="Rows"
            value={String(per)}
            current={String(per)}
            options={SIZES.map((s) => ({ label: `${s} rows`, href: href({ per: s === "25" ? undefined : s, page: undefined }), active: String(per) === s }))}
          />
        </div>
      </div>
    </>
  );
}
