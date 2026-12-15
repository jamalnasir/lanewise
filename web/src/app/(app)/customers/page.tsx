import clsx from "clsx";
import { ArrowDown, ArrowUp, Check, Download, Plus, Search } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { AgentDraftCards } from "@/components/customers/AgentDraftCards";
import { TablePager } from "@/components/customers/TablePager";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, ButtonLink, CompanyMark, Eyebrow, Pill } from "@/components/ui";
import { api, getMe, type AIDraft, type CustomerPage, type InboxCounts, type FeedbackSummary } from "@/lib/api";
import { can } from "@/lib/roles";
import {
  CUSTOMER_PAGE_SIZE,
  CUSTOMER_STATUSES,
  channelLabel,
  customerStatusLabel,
  customerStatusTone,
  tierLabel,
} from "@/lib/customers";
import { fmtInt, fmtMoney, fmtPct, fmtTime } from "@/lib/format";
import { dayLabel } from "@/lib/inbox";
import { getTimeZone } from "@/lib/timezone";

import { ImportButton } from "./ImportDialog";

export const metadata = { title: "Customers" };

const SORTS = ["name", "active", "on_time", "health"] as const;
type Sort = (typeof SORTS)[number];
type Params = { q?: string; status?: string; sort?: string; order?: string; page?: string };

function href(p: { q?: string; status?: string; sort?: string; order?: string; page?: number }) {
  const qs = new URLSearchParams();
  if (p.q) qs.set("q", p.q);
  if (p.status && p.status !== "all") qs.set("status", p.status);
  if (p.sort && p.sort !== "name") qs.set("sort", p.sort);
  if (p.order === "desc") qs.set("order", "desc");
  if (p.page && p.page > 1) qs.set("page", String(p.page));
  const s = qs.toString();
  return `/customers${s ? `?${s}` : ""}`;
}

function Stat({ label, value, badge, note }: { label: string; value: string; badge?: React.ReactNode; note: string }) {
  return (
    <div className="min-w-0 flex-1 border-l border-line pl-6 first:border-l-0 first:pl-0">
      <Eyebrow>{label}</Eyebrow>
      <div className="mt-2 flex items-center gap-2">
        <span className="num text-[28px] leading-none font-semibold tracking-[-0.02em]">{value}</span>
        {badge}
      </div>
      <p className="mt-2 truncate text-[12px] text-muted">{note}</p>
    </div>
  );
}

const chip = (on: boolean) =>
  clsx(
    "flex h-[30px] shrink-0 items-center gap-2 rounded-full px-3 text-[12px] font-medium whitespace-nowrap",
    on ? "bg-ink text-white" : "border border-line bg-white text-ink-2 hover:border-line-strong hover:text-ink",
  );
const chipCount = (on: boolean) => clsx("num rounded-full px-1 leading-4", on ? "bg-[#1e1e22] text-[#a1a1a8]" : "bg-panel-2 text-muted");

/** "Today" / "Yesterday" / "Oct 1" for the last interaction column. */
function day(iso: string, tz: string) {
  const d = dayLabel(iso, tz);
  return d === "Today" || d === "Yesterday" ? d : d.replace(/^\w+, /, "");
}

export default async function CustomersPage({ searchParams }: { searchParams: Promise<Params> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  const q = (sp.q ?? "").trim().slice(0, 100);
  const status = CUSTOMER_STATUSES.some((s) => s.value === sp.status) ? sp.status! : "all";
  const sort: Sort = SORTS.includes(sp.sort as Sort) ? (sp.sort as Sort) : "name";
  const order = sp.order === "desc" ? "desc" : "asc";
  const page = Math.max(1, Number(sp.page) || 1);

  let data: CustomerPage;
  let all: CustomerPage;
  let inbox: InboxCounts | null = null;
  let drafts: AIDraft[] = [];
  let feedback: FeedbackSummary | null = null;
  const canEdit = can((await getMe()).access, "customers", "edit");
  try {
    [data, all, inbox, drafts, feedback] = await Promise.all([
      api.customerList({
        q,
        status: status === "all" ? undefined : status,
        sort,
        order,
        limit: CUSTOMER_PAGE_SIZE,
        offset: (page - 1) * CUSTOMER_PAGE_SIZE,
      }),
      api.customerList({ limit: 200 }),
      api.inboxCounts().catch(() => null), // Communication may be unavailable; the KPI then hides
      api
        .aiDrafts()
        .then((r) => r.items)
        .catch(() => [] as AIDraft[]), // the agent row simply hides
      api.feedbackSummary({ days: 90 }).catch(() => null),
    ]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Network / Customers" title="Customers" />
        <ApiErrorState error={e} />
      </>
    );
  }

  const accounts = all.items;
  const active = accounts.reduce((n, c) => n + c.stats.active_shipments, 0);
  const completed = accounts.reduce((n, c) => n + c.stats.completed_shipments, 0);
  const onTimeWeighted = completed
    ? accounts.reduce((n, c) => n + (c.stats.on_time_rate ?? 0) * c.stats.completed_shipments, 0) / completed
    : null;
  const atRisk = accounts.filter((c) => c.status === "at_risk");
  // Charges on loads delivered in the last 30 days, against the 30 days before.
  const revenue = accounts.reduce((n, c) => n + Number(c.stats.revenue_30d ?? 0), 0);
  const revenuePrev = accounts.reduce((n, c) => n + Number(c.stats.revenue_prev_30d ?? 0), 0);
  const change = revenuePrev > 0 ? ((revenue - revenuePrev) / revenuePrev) * 100 : null;
  // A tiny prior period (e.g. a new workspace) makes the change meaningless: show none.
  const revenueDelta = change !== null && Math.abs(change) <= 500 ? change : null;
  const exportQs = new URLSearchParams({ ...(q ? { q } : {}), ...(status !== "all" ? { status } : {}) });
  // Drafts that belong to an account on this page show "AI draft" in the last-interaction column.
  const draftFor = new Map(drafts.filter((d) => d.customer_id).map((d) => [d.customer_id!, d]));

  const sortLink = (col: Sort, label: string) => {
    const on = sort === col;
    const next = on && order === "asc" ? "desc" : on ? "asc" : col === "name" ? "asc" : "desc";
    return (
      <Link
        href={href({ q, status, sort: col, order: next })}
        className={clsx("inline-flex items-center gap-1 hover:text-ink", on && "text-ink")}
        aria-label={`Sort by ${label}`}
      >
        {label}
        {on && (order === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
      </Link>
    );
  };

  return (
    <>
      <Topbar
        breadcrumb="Network / Customers"
        title="Customers"
        actions={
          <>
            {canEdit && <ImportButton />}
            <a
              href={`/api/customers/export${exportQs.size ? `?${exportQs}` : ""}`}
              className="inline-flex h-11 items-center gap-2 rounded-lg border border-line-strong bg-white px-5 text-[13px] font-medium hover:bg-panel"
            >
              <Download size={17} /> Export CSV
            </a>
            {canEdit && (
              <ButtonLink href="/customers/new" variant="primary">
                <Plus size={18} /> New customer
              </ButtonLink>
            )}
          </>
        }
      />

      <div className="flex flex-col gap-5">
        <div className="flex gap-6">
          <Stat label="Accounts" value={fmtInt(all.total)} note="All tiers" />
          <Stat
            label="Revenue · 30 days"
            value={fmtMoney(revenue, revenue >= 10000)}
            badge={
              revenueDelta !== null ? (
                <span className={clsx("num rounded-full px-2 py-0.5 text-[12px] font-medium", revenueDelta >= 0 ? "bg-lime text-ink" : "bg-bad-bg text-bad")}>
                  {revenueDelta >= 0 ? "+" : "−"}
                  {Math.abs(revenueDelta).toFixed(1)}%
                </span>
              ) : undefined
            }
            note={revenuePrev > 0 ? `vs ${fmtMoney(revenuePrev, revenuePrev >= 10000)} prior 30 days` : "Delivered loads' charges"}
          />
          <Stat label="Active shipments" value={fmtInt(active)} note="Across all accounts" />
          <Stat label="On-time, all accounts" value={fmtPct(onTimeWeighted)} note={`${fmtInt(completed)} delivered`} />
          {inbox && (
            <Stat
              label="Open conversations"
              value={fmtInt(inbox.customers)}
              badge={
                inbox.ai_drafts > 0 ? (
                  <span className="num rounded-full bg-panel-2 px-2 py-0.5 text-[12px] font-medium text-ink-2">{inbox.ai_drafts} AI drafts</span>
                ) : undefined
              }
              note={`${fmtInt(inbox.unread)} unread`}
            />
          )}
          <Stat
            label="Accounts at risk"
            value={fmtInt(atRisk.length)}
            badge={atRisk.length > 0 ? <span className="rounded-full bg-warn-bg px-2 py-0.5 text-[12px] font-medium text-warn">At risk</span> : undefined}
            note={atRisk.map((c) => c.name.split(" ")[0]).join(", ") || "None"}
          />
          {feedback && (
            <Stat
              label="NPS · 90 days"
              value={feedback.overall.nps != null ? String(feedback.overall.nps) : "—"}
              badge={
                feedback.overall.nps != null && feedback.previous.nps != null && feedback.overall.nps !== feedback.previous.nps ? (
                  <span className={clsx("num rounded-full px-2 py-0.5 text-[12px] font-medium", feedback.overall.nps > feedback.previous.nps ? "bg-lime text-ink" : "bg-bad-bg text-bad")}>
                    {feedback.overall.nps > feedback.previous.nps ? "+" : "−"}
                    {Math.abs(feedback.overall.nps - feedback.previous.nps)}
                  </span>
                ) : undefined
              }
              note={feedback.overall.nps_responses ? `${fmtInt(feedback.overall.nps_responses)} responses` : "No ratings yet · asked on tracking pages"}
            />
          )}
        </div>

        <AgentDraftCards drafts={drafts} />

        <div className="flex flex-wrap items-center gap-3">
          <nav className="flex flex-wrap gap-2" aria-label="Status">
            {[{ value: "all", label: "All" }, ...CUSTOMER_STATUSES].map((s) => {
              const on = status === s.value;
              const n = data.counts[s.value as keyof CustomerPage["counts"]] ?? 0;
              return (
                <Link key={s.value} href={href({ q, status: s.value, sort, order })} aria-current={on ? "page" : undefined} className={chip(on)}>
                  {on && <Check size={12} />}
                  {s.label} <span className={chipCount(on)}>{n}</span>
                </Link>
              );
            })}
          </nav>
          {q && (
            <Link href={href({ status, sort, order })} className={chip(true)}>
              “{q}” <span className="text-white/60">✕</span>
            </Link>
          )}
          <form action="/customers" className="relative ml-auto">
            {status !== "all" && <input type="hidden" name="status" value={status} />}
            {sort !== "name" && <input type="hidden" name="sort" value={sort} />}
            {order === "desc" && <input type="hidden" name="order" value="desc" />}
            <Search size={15} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" />
            <input
              name="q"
              defaultValue={q}
              placeholder="Search name, legal name or contact"
              aria-label="Search customers"
              className="h-9 w-[300px] rounded-full border border-line bg-white pr-4 pl-10 text-[13px] outline-none placeholder:text-faint focus:border-brand focus:ring-2 focus:ring-brand-100"
            />
          </form>
        </div>

        <div className="overflow-hidden rounded-3xl border border-line bg-white">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1080px] table-fixed border-collapse text-left text-[13px]">
              <colgroup>
                <col className="w-[25%]" />
                <col className="w-[19%]" />
                <col className="w-[6%]" />
                <col className="w-[8%]" />
                <col className="w-[7%]" />
                <col className="w-[9%]" />
                <col className="w-[8%]" />
                <col className="w-[10%]" />
                <col className="w-[8%]" />
              </colgroup>
              <thead>
                <tr className="eyebrow h-10 border-b border-line bg-panel">
                  <th className="px-2 ps-4 font-medium">{sortLink("name", "Company")}</th>
                  <th className="px-2 font-medium">Primary contact</th>
                  <th className="px-2 font-medium">{sortLink("active", "Active")}</th>
                  <th className="px-2 font-medium">Completed</th>
                  <th className="px-2 font-medium">{sortLink("on_time", "On-time")}</th>
                  <th className="px-2 font-medium">Revenue · 30d</th>
                  <th className="px-2 font-medium">{sortLink("health", "Health")}</th>
                  <th className="px-2 font-medium">Last interaction</th>
                  <th className="px-2 pe-4 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((c) => {
                  const primary = c.contacts.find((p) => p.is_primary) ?? c.contacts[0];
                  const rate = c.stats.on_time_rate;
                  const link = `/customers/${c.id}`;
                  const last = c.last_interaction;
                  const draft = draftFor.get(c.id);
                  return (
                    <tr key={c.id} className="group h-15 border-b border-line last:border-b-0 hover:bg-panel">
                      <td className="px-2 py-2.5 ps-4">
                        <Link href={link} className="flex min-w-0 items-center gap-2.5">
                          <CompanyMark name={c.name} size={28} />
                          <span className="min-w-0 leading-tight">
                            <span className="block truncate font-medium group-hover:text-brand">{c.name}</span>
                            <span className="mt-1 block truncate text-[12px] text-muted">
                              {tierLabel[c.tier]}
                              {c.locations_summary ? ` · ${c.locations_summary}` : ""}
                            </span>
                          </span>
                        </Link>
                      </td>
                      <td className="px-2 py-2.5">
                        {primary ? (
                          <div className="flex min-w-0 items-center gap-2.5">
                            <Avatar name={primary.name} size={28} />
                            <div className="min-w-0 leading-tight">
                              <p className="truncate">{primary.name}</p>
                              <p className="mt-1 truncate text-[12px] text-muted">{primary.title}</p>
                            </div>
                          </div>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                      <td className="num px-2 py-2.5">{c.stats.active_shipments}</td>
                      <td className="num px-2 py-2.5">{c.stats.completed_shipments}</td>
                      <td className={clsx("num px-2 py-2.5", rate != null && rate < 0.95 && "text-warn")}>{fmtPct(rate)}</td>
                      <td className="num px-2 py-2.5">{Number(c.stats.revenue_30d ?? 0) > 0 ? fmtMoney(Number(c.stats.revenue_30d), true) : "—"}</td>
                      <td className="px-2 py-2.5">
                        <span className="flex items-center gap-2">
                          <span className="num w-6">{c.health_score}</span>
                          <span className="h-1 w-12 rounded-full bg-panel-2">
                            <span
                              className={clsx("block h-full rounded-full", c.health_score >= 80 ? "bg-[#84cc16]" : c.health_score >= 70 ? "bg-[#f59e0b]" : "bg-bad")}
                              style={{ width: `${c.health_score}%` }}
                            />
                          </span>
                        </span>
                      </td>
                      <td className="px-2 py-2.5 leading-tight">
                        {draft ? (
                          <>
                            <p>{day(draft.created_at, tz)}</p>
                            <Link href={`/inbox?tab=ai&d=${draft.id}`} className="num mt-1 block text-[12px] text-brand hover:underline">
                              AI draft · {fmtTime(draft.created_at, tz)}
                            </Link>
                          </>
                        ) : last ? (
                          <>
                            <p>{day(last.at, tz)}</p>
                            <p className="num mt-1 text-[12px] text-muted">
                              {channelLabel[last.channel] ?? last.channel} · {fmtTime(last.at, tz)}
                            </p>
                          </>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                      <td className="px-2 py-2.5 pe-4">
                        <Pill tone={customerStatusTone[c.status]} className="!px-2 !py-0.5">
                          {customerStatusLabel[c.status]}
                        </Pill>
                      </td>
                    </tr>
                  );
                })}
                {data.items.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-12 text-center text-[13px] text-muted">
                      {q ? `No customers match “${q}”.` : "No customers here yet."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <TablePager page={page} total={data.total} pageSize={CUSTOMER_PAGE_SIZE} noun="accounts" href={(p) => href({ q, status, sort, order, page: p })} />
        </div>
      </div>
    </>
  );
}
