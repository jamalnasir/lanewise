import clsx from "clsx";
import { ArrowDownUp, ChevronLeft, ChevronRight, Download, Plus, Search } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { FilterChip } from "@/components/shipments/FilterChip";
import { AgentOrb, ButtonLink, TabLink } from "@/components/ui";
import { api, type CustomerPage, type ShipmentPage, type Suggestion } from "@/lib/api";
import { fmtInt } from "@/lib/format";

import { ShipmentsTable } from "./ShipmentsTable";

export const metadata = { title: "Shipments" };

const SIZES = [10, 25, 50] as const;
const views = [
  { key: "all", label: "All" },
  { key: "in_transit", label: "In transit" },
  { key: "at_risk", label: "At risk" },
  { key: "delayed", label: "Delayed" },
  { key: "delivered", label: "Delivered" },
  { key: "exceptions", label: "Exceptions" },
] as const;

type Params = { view?: string; q?: string; customer_id?: string; page?: number; per?: number };

function href({ view, q, customer_id, page, per }: Params) {
  const qs = new URLSearchParams();
  if (view && view !== "all") qs.set("view", view);
  if (q) qs.set("q", q);
  if (customer_id) qs.set("customer_id", customer_id);
  if (page && page > 1) qs.set("page", String(page));
  if (per && per !== SIZES[0]) qs.set("per", String(per));
  const s = qs.toString();
  return `/shipments${s ? `?${s}` : ""}`;
}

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

export default async function ShipmentsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; q?: string; page?: string; per?: string; customer_id?: string }>;
}) {
  const sp = await searchParams;
  const view = views.some((v) => v.key === sp.view) ? sp.view! : "all";
  const page = Math.max(1, Number(sp.page) || 1);
  const per = SIZES.find((s) => String(s) === sp.per) ?? SIZES[0];
  const q = sp.q?.trim().slice(0, 100) || undefined;

  const customerId = /^[0-9a-f-]{36}$/i.test(sp.customer_id ?? "") ? sp.customer_id : undefined;
  let data: ShipmentPage;
  let customers: CustomerPage;
  try {
    [data, customers] = await Promise.all([
      api.shipments({ view, q, customer_id: customerId, limit: per, offset: (page - 1) * per }),
      api.customers(200),
    ]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Operations / Shipments" title="Shipments" />
        <ApiErrorState error={e} />
      </>
    );
  }
  // Open agent suggestions name the load they are about in `ref` (the shipment number).
  const open: Suggestion[] = await api
    .suggestions({ status: "open", limit: 100 })
    .then((r) => r.items)
    .catch(() => []);
  const flaggedRefs = [...new Set(open.map((s) => s.ref).filter(Boolean))];
  const flagged = Object.fromEntries(open.filter((s) => s.ref).map((s) => [s.ref, s.agent_label]));

  const base = { view, q, customer_id: customerId, per };
  const pages = Math.max(1, Math.ceil(data.total / per));
  const from = data.total ? (page - 1) * per + 1 : 0;
  const to = Math.min(page * per, data.total);
  const customer = customers.items.find((c) => c.id === customerId);
  const exportQs = new URLSearchParams(Object.entries({ view, q: q ?? "", customer_id: customerId ?? "" }).filter(([, v]) => v && v !== "all"));

  return (
    <>
      <Topbar
        breadcrumb="Operations / Shipments"
        title="Shipments"
        actions={
          <>
            <form action="/shipments" role="search" className="relative hidden lg:block">
              {view !== "all" && <input type="hidden" name="view" value={view} />}
              {customerId && <input type="hidden" name="customer_id" value={customerId} />}
              {per !== SIZES[0] && <input type="hidden" name="per" value={per} />}
              <Search size={16} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" />
              <input
                name="q"
                defaultValue={q}
                maxLength={100}
                placeholder="Search shipments, drivers…"
                aria-label="Search shipments"
                className="h-10 w-[240px] rounded-full bg-panel pr-4 pl-10 text-[13px] outline-none placeholder:text-faint focus:bg-white focus:ring-2 focus:ring-brand-200"
              />
            </form>
            <a
              href={`/api/shipments/export?${exportQs}`}
              className="flex h-10 items-center gap-2 rounded-full border border-line-strong bg-white px-4 text-[13px] font-medium hover:bg-panel"
              title="Download every shipment in this view as CSV"
            >
              <Download size={15} /> Export
            </a>
            <ButtonLink href="/shipments/new" variant="primary" className="!h-10">
              <Plus size={16} /> New shipment
            </ButtonLink>
          </>
        }
      />

      <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-b border-line">
        <nav className="flex flex-wrap gap-x-7" aria-label="Shipment views">
          {views.map((v) => (
            <TabLink key={v.key} href={href({ ...base, view: v.key })} active={view === v.key} count={fmtInt(data.counts[v.key])}>
              {v.label}
            </TabLink>
          ))}
        </nav>
        {flaggedRefs.length > 0 && (
          <Link
            href="/agents"
            className="mb-2.5 flex items-center gap-2 rounded-full bg-brand-50 py-1 pr-3 pl-1 text-[12px] font-medium text-brand hover:bg-brand-100"
            title="Shipments with an open suggestion from an AI agent"
          >
            <AgentOrb size={20} />
            Agents flagged {fmtInt(flaggedRefs.length)} load{flaggedRefs.length === 1 ? "" : "s"}
          </Link>
        )}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <FilterChip
          label="Customer"
          value={customer?.name ?? "All"}
          options={[
            { label: "All customers", href: href({ ...base, customer_id: undefined }), active: !customerId },
            ...customers.items.map((c) => ({ label: c.name, href: href({ ...base, customer_id: c.id }), active: c.id === customerId })),
          ]}
        />
        <FilterChip
          label="Status"
          value={views.find((v) => v.key === view)!.label}
          options={views.map((v) => ({ label: v.label, href: href({ ...base, view: v.key }), active: v.key === view, hint: fmtInt(data.counts[v.key]) }))}
        />
        {q && (
          <Link href={href({ ...base, q: undefined })} className="flex h-8 items-center gap-2 rounded-full bg-ink px-3 text-[12px] text-white" title="Clear search">
            <span className="text-white/60">Search</span> “{q}” <span className="text-white/60">✕</span>
          </Link>
        )}
        {(customerId || q || view !== "all") && (
          <Link href={href({ per })} className="px-2 text-[12px] text-muted hover:text-ink">
            Clear filters
          </Link>
        )}
        <p className="ml-auto flex items-center gap-2 text-[12px] text-muted">
          Sorted by risk, then soonest ETA
          <span className="flex h-8 w-8 items-center justify-center rounded-full border border-line-strong text-ink-2" aria-hidden>
            <ArrowDownUp size={14} />
          </span>
        </p>
      </div>

      <div className="rounded-2xl border border-line bg-white">
        <ShipmentsTable items={data.items} flagged={flagged} />

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-b-2xl border-t border-line bg-panel px-5 py-3 text-[12px] text-muted">
          <p>
            Showing <span className="num font-medium text-ink">{from}–{to}</span> of {fmtInt(data.total)} shipments
          </p>
          <nav className="flex items-center gap-1" aria-label="Pagination">
            {page > 1 ? (
              <Link href={href({ ...base, page: page - 1 })} aria-label="Previous page" className="rounded-md p-1 text-ink hover:bg-white">
                <ChevronLeft size={15} />
              </Link>
            ) : (
              <span className="p-1 text-faint">
                <ChevronLeft size={15} />
              </span>
            )}
            {pageList(page, pages).map((p, i) =>
              p === "…" ? (
                <span key={`gap-${i}`} className="px-1">
                  …
                </span>
              ) : (
                <Link
                  key={p}
                  href={href({ ...base, page: p })}
                  aria-current={p === page ? "page" : undefined}
                  className={clsx("num min-w-7 rounded-md px-2 py-1 text-center", p === page ? "bg-ink font-medium text-white" : "text-ink-2 hover:bg-white")}
                >
                  {p}
                </Link>
              ),
            )}
            {page < pages ? (
              <Link href={href({ ...base, page: page + 1 })} aria-label="Next page" className="rounded-md p-1 text-ink hover:bg-white">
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
            className="[&>summary]:bg-white"
            options={SIZES.map((s) => ({ label: `${s} rows`, href: href({ ...base, per: s, page: 1 }), active: s === per }))}
          />
        </div>
      </div>
    </>
  );
}
