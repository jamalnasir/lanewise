import clsx from "clsx";
import { ChevronLeft, ChevronRight, Download, Plus } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { SearchBox, Topbar } from "@/components/shell/Topbar";
import { ButtonLink, TabLink } from "@/components/ui";
import { api, type CustomerPage, type ShipmentPage } from "@/lib/api";
import { fmtInt } from "@/lib/format";

import { CustomerFilter } from "./CustomerFilter";
import { ShipmentsTable } from "./ShipmentsTable";

export const metadata = { title: "Shipments" };

const PAGE_SIZE = 10;
const views = [
  { key: "all", label: "All" },
  { key: "in_transit", label: "In transit" },
  { key: "at_risk", label: "At risk" },
  { key: "delayed", label: "Delayed" },
  { key: "delivered", label: "Delivered" },
  { key: "exceptions", label: "Exceptions" },
] as const;

function href(params: Record<string, string | number | undefined>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "" && v !== "all" && v !== 1) qs.set(k, String(v));
  const s = qs.toString();
  return `/shipments${s ? `?${s}` : ""}`;
}

export default async function ShipmentsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; q?: string; page?: string; customer_id?: string }>;
}) {
  const sp = await searchParams;
  const view = views.some((v) => v.key === sp.view) ? sp.view! : "all";
  const page = Math.max(1, Number(sp.page) || 1);

  const customerId = /^[0-9a-f-]{36}$/i.test(sp.customer_id ?? "") ? sp.customer_id : undefined;
  let data: ShipmentPage;
  let customers: CustomerPage;
  try {
    [data, customers] = await Promise.all([
      api.shipments({ view, q: sp.q, customer_id: customerId, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }),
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

  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
  const from = data.total ? (page - 1) * PAGE_SIZE + 1 : 0;
  const to = Math.min(page * PAGE_SIZE, data.total);
  const pageList = Array.from(new Set([1, 2, 3, page, pages].filter((p) => p >= 1 && p <= pages))).sort((a, b) => a - b);

  return (
    <>
      <Topbar
        breadcrumb="Operations / Shipments"
        title="Shipments"
        actions={
          <>
            <SearchBox />
            <a
              href={`/api/shipments/export?${new URLSearchParams(Object.entries({ view, q: sp.q ?? "", customer_id: customerId ?? "" }).filter(([, v]) => v && v !== "all"))}`}
              className="flex h-11 items-center gap-2 rounded-full border border-line-strong px-5 text-[14.5px] font-medium hover:bg-panel"
              title="Download every shipment in this view as CSV"
            >
              <Download size={17} /> Export
            </a>
            <ButtonLink href="/shipments/new" variant="primary">
              <Plus size={18} /> New shipment
            </ButtonLink>
          </>
        }
      />

      <div className="mb-5 flex items-end justify-between border-b border-line">
        <nav className="flex gap-9" aria-label="Shipment views">
          {views.map((v) => (
            <TabLink key={v.key} href={href({ view: v.key, q: sp.q, customer_id: customerId })} active={view === v.key} count={fmtInt(data.counts[v.key])}>
              {v.label}
            </TabLink>
          ))}
        </nav>
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-2.5">
        <CustomerFilter customers={customers.items.map((c) => ({ id: c.id, name: c.name }))} />
        {sp.q && (
          <Link href={href({ view, customer_id: customerId })} className="flex h-10 items-center gap-2 rounded-full bg-ink px-4 text-[14px] text-white">
            “{sp.q}” <span className="text-white/60">✕</span>
          </Link>
        )}
        <p className="ml-auto text-[14px] text-muted">Highest risk first, then soonest ETA</p>
      </div>

      <ShipmentsTable items={data.items} />

      <div className="mt-5 flex items-center justify-between px-2 text-[14px] text-muted">
        <p>
          Showing <span className="num font-medium text-ink">{from}–{to}</span> of {fmtInt(data.total)} shipments
        </p>
        <nav className="flex items-center gap-1" aria-label="Pagination">
          <Link href={href({ view, q: sp.q, customer_id: customerId, page: Math.max(1, page - 1) })} aria-label="Previous page" className="p-2 text-ink">
            <ChevronLeft size={16} />
          </Link>
          {pageList.map((p, i) => (
            <span key={p} className="flex items-center">
              {i > 0 && p - pageList[i - 1]! > 1 && <span className="px-2">…</span>}
              <Link
                href={href({ view, q: sp.q, customer_id: customerId, page: p })}
                className={clsx("num flex h-9 min-w-9 items-center justify-center rounded-xl px-2", p === page ? "bg-ink font-medium text-white" : "text-ink-2 hover:bg-panel")}
              >
                {p}
              </Link>
            </span>
          ))}
          <Link href={href({ view, q: sp.q, customer_id: customerId, page: Math.min(pages, page + 1) })} aria-label="Next page" className="p-2 text-ink">
            <ChevronRight size={16} />
          </Link>
        </nav>
        <p>
          Rows <span className="font-medium text-ink">{PAGE_SIZE}</span>
        </p>
      </div>
    </>
  );
}
