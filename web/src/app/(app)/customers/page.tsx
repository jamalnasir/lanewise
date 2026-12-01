import clsx from "clsx";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Download, Plus, Search } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, ButtonLink, CompanyMark, Count, Eyebrow, Pill } from "@/components/ui";
import { api, type CustomerPage, type InboxCounts } from "@/lib/api";
import {
  CUSTOMER_PAGE_SIZE,
  CUSTOMER_STATUSES,
  channelLabel,
  customerStatusLabel,
  customerStatusTone,
  tierLabel,
} from "@/lib/customers";
import { fmtDateWith, fmtInt, fmtPct, fmtTime } from "@/lib/format";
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

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="flex-1 border-l border-line pl-6 first:border-l-0 first:pl-0">
      <Eyebrow>{label}</Eyebrow>
      <div className="mt-2 flex items-center gap-2.5">
        <span className="num text-[34px] leading-none tracking-[-0.03em] font-light">{value}</span>
      </div>
      <p className="mt-2.5 text-[12.5px] text-muted">{note}</p>
    </div>
  );
}

function lastSeen(iso: string, tz: string) {
  const day = (d: string | Date) => fmtDateWith(d, tz, { year: "numeric", month: "2-digit", day: "2-digit" });
  return day(iso) === day(new Date()) ? fmtTime(iso, tz) : fmtDateWith(iso, tz, { month: "short", day: "numeric" });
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
  try {
    [data, all, inbox] = await Promise.all([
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
    ]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="CRM / Customers" title="Customers" />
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
  const pages = Math.max(1, Math.ceil(data.total / CUSTOMER_PAGE_SIZE));
  const from = data.total ? (page - 1) * CUSTOMER_PAGE_SIZE + 1 : 0;
  const to = Math.min(data.total, page * CUSTOMER_PAGE_SIZE);
  const exportQs = new URLSearchParams({ ...(q ? { q } : {}), ...(status !== "all" ? { status } : {}) });

  const sortLink = (col: Sort, label: string, right?: boolean) => {
    const on = sort === col;
    const next = on && order === "asc" ? "desc" : on ? "asc" : col === "name" ? "asc" : "desc";
    return (
      <Link
        href={href({ q, status, sort: col, order: next })}
        className={clsx("inline-flex items-center gap-1 hover:text-ink", on && "text-ink", right && "flex-row-reverse")}
        aria-label={`Sort by ${label}`}
      >
        {label}
        {on && (order === "asc" ? <ArrowUp size={13} /> : <ArrowDown size={13} />)}
      </Link>
    );
  };

  return (
    <>
      <Topbar
        breadcrumb="CRM / Customers"
        title="Customers"
        actions={
          <>
            <ImportButton />
            <a href={`/api/customers/export${exportQs.size ? `?${exportQs}` : ""}`} className="inline-flex h-11 items-center gap-2 rounded-full border border-line-strong bg-white px-5 text-[13px] font-medium hover:bg-panel">
              <Download size={17} /> Export CSV
            </a>
            <ButtonLink href="/customers/new" variant="primary">
              <Plus size={18} /> New customer
            </ButtonLink>
          </>
        }
      />

      <div className="mb-8 flex gap-6">
        <Stat label="Accounts" value={fmtInt(all.total)} note="All tiers" />
        <Stat label="Active shipments" value={fmtInt(active)} note="Across all accounts" />
        <Stat label="On-time, all accounts" value={fmtPct(onTimeWeighted)} note={`${fmtInt(completed)} delivered`} />
        {inbox && <Stat label="Open conversations" value={fmtInt(inbox.customers)} note={`${fmtInt(inbox.ai_drafts)} AI drafts waiting`} />}
        <Stat label="Accounts at risk" value={fmtInt(atRisk.length)} note={atRisk.map((c) => c.name.split(" ")[0]).join(", ") || "None"} />
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-6">
        <nav className="flex gap-1 rounded-full bg-panel p-1" aria-label="Status">
          {[{ value: "all", label: "All" }, ...CUSTOMER_STATUSES].map((s) => {
            const on = status === s.value;
            const n = data.counts[s.value as keyof CustomerPage["counts"]] ?? 0;
            return (
              <Link
                key={s.value}
                href={href({ q, status: s.value, sort, order })}
                className={clsx("flex items-center gap-2 rounded-full px-4 py-2 text-[13px]", on ? "bg-white font-medium shadow-card" : "text-muted hover:text-ink")}
              >
                {s.label} <Count active={on}>{n}</Count>
              </Link>
            );
          })}
        </nav>
        <form action="/customers" className="relative ml-auto">
          {status !== "all" && <input type="hidden" name="status" value={status} />}
          {sort !== "name" && <input type="hidden" name="sort" value={sort} />}
          {order === "desc" && <input type="hidden" name="order" value="desc" />}
          <Search size={17} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
          <input
            name="q"
            defaultValue={q}
            placeholder="Search name, legal name or contact"
            aria-label="Search customers"
            className="h-11 w-[320px] rounded-full bg-panel pr-4 pl-11 text-[13px] outline-none placeholder:text-faint focus:bg-white focus:ring-2 focus:ring-brand-200"
          />
        </form>
        {q && (
          <Link href={href({ status, sort, order })} className="rounded-full bg-ink px-3 py-1.5 text-[12px] text-white">
            “{q}” <span className="text-white/60">✕</span>
          </Link>
        )}
      </div>

      <div className="overflow-hidden rounded-3xl bg-panel p-1.5">
        <table className="w-full border-separate border-spacing-0 text-left">
          <thead>
            <tr className="eyebrow">
              <th className="py-4 pl-5 font-medium">
                {sortLink("name", "Company")}
              </th>
              <th className="py-4 font-medium">Primary contact</th>
              <th className="py-4 pl-4 text-right font-medium">
                {sortLink("active", "Active", true)}
              </th>
              <th className="py-4 pl-6 text-right font-medium">Completed</th>
              <th className="py-4 pl-8 font-medium">
                {sortLink("on_time", "On-time")}
              </th>
              <th className="py-4 font-medium">
                {sortLink("health", "Health")}
              </th>
              <th className="py-4 font-medium">Last interaction</th>
              <th className="py-4 pr-5 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="bg-white [&>tr:first-child>td:first-child]:rounded-tl-2xl [&>tr:first-child>td:last-child]:rounded-tr-2xl [&>tr:last-child>td:first-child]:rounded-bl-2xl [&>tr:last-child>td:last-child]:rounded-br-2xl">
            {data.items.map((c) => {
              const primary = c.contacts.find((p) => p.is_primary) ?? c.contacts[0];
              const rate = c.stats.on_time_rate;
              const link = `/customers/${c.id}`;
              const last = c.last_interaction;
              return (
                <tr key={c.id} className="group text-[13px] hover:bg-[#fafafb]">
                  <td className="border-b border-line py-4 pl-5">
                    <Link href={link} className="flex items-center gap-3">
                      <CompanyMark name={c.name} size={36} />
                      <span className="leading-tight">
                        <span className="block font-medium group-hover:text-brand">{c.name}</span>
                        <span className="text-[12px] text-muted">
                          {tierLabel[c.tier]}
                          {c.locations_summary ? ` · ${c.locations_summary}` : ""}
                        </span>
                      </span>
                    </Link>
                  </td>
                  <td className="border-b border-line py-4">
                    {primary ? (
                      <div className="flex items-center gap-3">
                        <Avatar name={primary.name} size={34} />
                        <div className="leading-tight">
                          <p className="font-medium">{primary.name}</p>
                          <p className="text-[12px] text-muted">{primary.title}</p>
                        </div>
                      </div>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td className="num border-b border-line py-4 text-right">{c.stats.active_shipments}</td>
                  <td className="num border-b border-line py-4 pl-6 text-right">{c.stats.completed_shipments}</td>
                  <td className={clsx("num border-b border-line py-4 pl-8", rate != null && rate < 0.95 && "text-warn")}>{fmtPct(rate)}</td>
                  <td className="border-b border-line py-4">
                    <span className="flex items-center gap-2.5">
                      <span className="num w-7">{c.health_score}</span>
                      <span className="h-1.5 w-16 rounded-full bg-panel-2">
                        <span
                          className={clsx("block h-full rounded-full", c.health_score >= 80 ? "bg-[#84cc16]" : c.health_score >= 70 ? "bg-[#f59e0b]" : "bg-bad")}
                          style={{ width: `${c.health_score}%` }}
                        />
                      </span>
                    </span>
                  </td>
                  <td className="border-b border-line py-4 text-[12.5px]">
                    {last ? (
                      <span>
                        {channelLabel[last.channel] ?? last.channel} · <span className="num">{lastSeen(last.at, tz)}</span>
                      </span>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td className="border-b border-line py-4 pr-5">
                    <Pill tone={customerStatusTone[c.status]}>{customerStatusLabel[c.status]}</Pill>
                  </td>
                </tr>
              );
            })}
            {data.items.length === 0 && (
              <tr>
                <td colSpan={8} className="py-12 text-center text-[13px] text-muted">
                  {q ? `No customers match “${q}”.` : "No customers here yet."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-5 flex items-center justify-between px-2 text-[13px] text-muted">
        <p>
          Showing <span className="num font-medium text-ink">{from}–{to}</span> of {fmtInt(data.total)} accounts
        </p>
        {pages > 1 && (
          <nav className="flex items-center gap-1" aria-label="Pagination">
            <Link href={href({ q, status, sort, order, page: Math.max(1, page - 1) })} aria-label="Previous page" className="p-2 text-ink">
              <ChevronLeft size={16} />
            </Link>
            {Array.from({ length: pages }, (_, i) => i + 1)
              .filter((p) => p === 1 || p === pages || Math.abs(p - page) <= 1)
              .map((p, i, list) => (
                <span key={p} className="flex items-center">
                  {i > 0 && p - list[i - 1]! > 1 && <span className="px-2">…</span>}
                  <Link
                    href={href({ q, status, sort, order, page: p })}
                    className={clsx("num flex h-9 min-w-9 items-center justify-center rounded-xl px-2", p === page ? "bg-ink font-medium text-white" : "text-ink-2 hover:bg-panel")}
                  >
                    {p}
                  </Link>
                </span>
              ))}
            <Link href={href({ q, status, sort, order, page: Math.min(pages, page + 1) })} aria-label="Next page" className="p-2 text-ink">
              <ChevronRight size={16} />
            </Link>
          </nav>
        )}
        <p>
          Rows <span className="font-medium text-ink">{CUSTOMER_PAGE_SIZE}</span>
        </p>
      </div>
    </>
  );
}
