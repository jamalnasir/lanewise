import clsx from "clsx";
import { AlertTriangle, Download, Plus, Search } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { StatusPill } from "@/components/ui";
import { fmtDateWith, fmtDay, fmtWindow } from "@/lib/format";
import { brandStyle } from "@/lib/brand";
import { portalApi } from "@/lib/portal";
import { getTimeZone } from "@/lib/timezone";

import { CancelBooking } from "./CancelBooking";
import { PortalHeader, PortalSupport } from "./PortalHeader";

export const metadata: Metadata = { title: "Customer portal", robots: { index: false, follow: false } };

const TABS = [
  { key: "shipments", label: "Shipments" },
  { key: "orders", label: "Orders" },
  { key: "stock", label: "Stock" },
  { key: "requests", label: "Requests" },
] as const;
const SHIPMENT_VIEWS = [
  { key: "active", label: "On the way" },
  { key: "delivered", label: "Delivered" },
  { key: "all", label: "All" },
];
const ORDER_VIEWS = [
  { key: "all", label: "All" },
  { key: "open", label: "Waiting to ship" },
  { key: "shipped", label: "Shipped" },
];
const ORDER_STATUS: Record<string, string> = { open: "Waiting to ship", shipped: "Shipped", closed: "Closed in store" };
const PAGE = 25;

type SP = { tab?: string; view?: string; q?: string; page?: string; sent?: string };
const BOOKING: Record<string, { label: string; cls: string }> = {
  pending: { label: "Waiting for review", cls: "bg-warn-bg text-warn" },
  booked: { label: "Booked", cls: "bg-ok-bg text-ok" },
  declined: { label: "Declined", cls: "bg-bad-bg text-bad" },
  cancelled: { label: "Withdrawn", cls: "bg-panel-2 text-ink-2" },
};

function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "warn" }) {
  return (
    <div className="flex flex-col gap-1 rounded-3xl bg-white p-4 shadow-card">
      <span className="eyebrow">{label}</span>
      <span className={clsx("num text-[26px] leading-8 font-light tracking-[-0.02em]", tone === "warn" && "text-warn")}>{value}</span>
      {hint && <span className="text-[12px] text-muted">{hint}</span>}
    </div>
  );
}

function href(slug: string, sp: SP) {
  const q = new URLSearchParams(Object.entries(sp).filter(([, v]) => v) as [string, string][]);
  return `/portal/${slug}${q.size ? `?${q}` : ""}`;
}

function Chips({ slug, sp, views, current }: { slug: string; sp: SP; views: { key: string; label: string }[]; current: string }) {
  return (
    <nav className="flex flex-wrap gap-1.5" aria-label="Filter">
      {views.map((v) => (
        <Link
          key={v.key}
          href={href(slug, { tab: sp.tab, view: v.key, q: sp.q })}
          aria-current={current === v.key ? "page" : undefined}
          className={clsx(
            "rounded-full px-3 py-1.5 text-[12.5px] font-medium",
            current === v.key ? "bg-ink text-white" : "bg-white text-ink-2 shadow-card hover:bg-panel",
          )}
        >
          {v.label}
        </Link>
      ))}
    </nav>
  );
}

function SearchBox({ slug, sp, placeholder }: { slug: string; sp: SP; placeholder: string }) {
  return (
    <form action={`/portal/${slug}`} className="relative w-full sm:w-72">
      <input type="hidden" name="tab" value={sp.tab ?? "shipments"} />
      {sp.view && <input type="hidden" name="view" value={sp.view} />}
      <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
      <input
        name="q"
        defaultValue={sp.q}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-9 w-full rounded-full border border-line bg-white pr-3 pl-9 text-[13px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100"
      />
    </form>
  );
}

function CsvLink({ href }: { href: string }) {
  return (
    <a
      href={href}
      download
      className="flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-line-strong bg-white px-3 text-[12.5px] font-medium hover:bg-panel"
    >
      <Download size={14} /> CSV
    </a>
  );
}

function Pager({ slug, sp, total, page }: { slug: string; sp: SP; total: number; page: number }) {
  const pages = Math.ceil(total / PAGE);
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-between px-4 py-3 text-[12.5px] text-muted">
      <span>
        {(page - 1) * PAGE + 1}–{Math.min(total, page * PAGE)} of {total}
      </span>
      <span className="flex gap-2">
        {page > 1 && (
          <Link href={href(slug, { ...sp, page: String(page - 1) })} className="font-medium text-brand hover:underline">
            Previous
          </Link>
        )}
        {page < pages && (
          <Link href={href(slug, { ...sp, page: String(page + 1) })} className="font-medium text-brand hover:underline">
            Next
          </Link>
        )}
      </span>
    </div>
  );
}

const frame = "overflow-x-auto rounded-3xl bg-white shadow-card";
const th = "eyebrow h-10 border-b border-line px-4 text-left font-normal";

async function Shipments({ slug, sp, tz }: { slug: string; sp: SP; tz: string }) {
  const view = SHIPMENT_VIEWS.some((v) => v.key === sp.view) ? sp.view! : "active";
  const page = Math.max(1, Number(sp.page) || 1);
  const data = await portalApi.shipments(slug, { view, q: sp.q, limit: PAGE, offset: (page - 1) * PAGE });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Chips slug={slug} sp={sp} views={SHIPMENT_VIEWS} current={view} />
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <SearchBox slug={slug} sp={{ ...sp, view }} placeholder="Shipment, reference, tracking, place" />
          <CsvLink href={`/portal/${slug}/files/shipments.csv?${new URLSearchParams({ view, ...(sp.q ? { q: sp.q } : {}) })}`} />
        </div>
      </div>
      <div className={frame}>
        {data.items.length === 0 ? (
          <p className="p-6 text-[13px] text-muted">{sp.q ? "No shipments match." : "No shipments here."}</p>
        ) : (
          <table className="w-full min-w-[720px] text-[13px]">
            <thead>
              <tr>
                <th className={th}>Shipment</th>
                <th className={th}>Going to</th>
                <th className={th}>{view === "delivered" ? "Delivered" : "Delivery window"}</th>
                <th className={th}>Carrier</th>
                <th className={th}>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((s) => (
                <tr key={s.id} className="border-t border-line first:border-t-0 hover:bg-panel/60">
                  <td className="px-4 py-3">
                    <Link href={`/portal/${slug}/shipments/${s.id}`} className="font-mono font-medium text-brand hover:underline">
                      {s.number}
                    </Link>
                    {s.reference && <span className="block text-[12px] text-muted">Ref {s.reference}</span>}
                  </td>
                  <td className="px-4 py-3">
                    <span className="block font-medium">{s.destination_name}</span>
                    <span className="text-[12px] text-muted">
                      {s.destination_city}, {s.destination_region}
                    </span>
                  </td>
                  <td className="num px-4 py-3">
                    {s.delivered_at ? (
                      fmtDateWith(s.delivered_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
                    ) : (
                      <>
                        {fmtDay(s.delivery_window_start, tz)}
                        <span className="block text-[12px] text-muted">{fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}</span>
                      </>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {s.carrier ? <span className="uppercase">{s.carrier}</span> : <span className="text-muted">—</span>}
                    {s.tracking_number && <span className="block font-mono text-[12px] text-muted">{s.tracking_number}</span>}
                  </td>
                  <td className="px-4 py-3">
                    <StatusPill status={s.status} risk_level="low" delay_minutes={0} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Pager slug={slug} sp={{ ...sp, view }} total={data.total} page={page} />
      </div>
    </>
  );
}

async function Orders({ slug, sp, tz }: { slug: string; sp: SP; tz: string }) {
  const view = ORDER_VIEWS.some((v) => v.key === sp.view) ? sp.view! : "all";
  const page = Math.max(1, Number(sp.page) || 1);
  const data = await portalApi.orders(slug, { status: view, q: sp.q, limit: PAGE, offset: (page - 1) * PAGE });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Chips slug={slug} sp={sp} views={ORDER_VIEWS} current={view} />
        <SearchBox slug={slug} sp={{ ...sp, view }} placeholder="Order number or buyer" />
      </div>
      <div className={frame}>
        {data.items.length === 0 ? (
          <p className="p-6 text-[13px] text-muted">{sp.q ? "No orders match." : "No store orders here."}</p>
        ) : (
          <table className="w-full min-w-[720px] text-[13px]">
            <thead>
              <tr>
                <th className={th}>Order</th>
                <th className={th}>Ship to</th>
                <th className={th}>Items</th>
                <th className={th}>Status</th>
                <th className={th}>Shipment</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((o) => (
                <tr key={o.id} className="border-t border-line align-top first:border-t-0">
                  <td className="px-4 py-3">
                    <span className="font-medium">{o.number}</span>
                    <span className="block text-[12px] text-muted">
                      {o.store} · {fmtDateWith(o.placed_at, tz, { month: "short", day: "numeric" })}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    {o.ship_to}
                    <span className="block text-[12px] text-muted">{[o.ship_city, o.ship_region].filter(Boolean).join(", ")}</span>
                  </td>
                  <td className="px-4 py-3">
                    {o.items.map((i, n) => (
                      <span key={n} className="block text-[12.5px]">
                        <span className="num">{i.quantity} ×</span> {i.title || i.sku}
                        {i.sku && <span className="ml-1 font-mono text-[11.5px] text-muted">{i.sku}</span>}
                      </span>
                    ))}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={clsx(
                        "rounded-full px-2.5 py-1 text-[11.5px] font-medium",
                        o.status === "open" ? "bg-warn-bg text-warn" : o.status === "shipped" ? "bg-ok-bg text-ok" : "bg-panel text-ink-2",
                      )}
                    >
                      {ORDER_STATUS[o.status] ?? o.status}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    {o.shipment_id ? (
                      <Link href={`/portal/${slug}/shipments/${o.shipment_id}`} className="font-mono font-medium text-brand hover:underline">
                        {o.shipment_number}
                      </Link>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                    {o.tracking_number && <span className="block font-mono text-[12px] text-muted">{o.tracking_number}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Pager slug={slug} sp={{ ...sp, view }} total={data.total} page={page} />
      </div>
    </>
  );
}

async function Requests({ slug, sp, tz }: { slug: string; sp: SP; tz: string }) {
  const page = Math.max(1, Number(sp.page) || 1);
  const data = await portalApi.bookings(slug, { limit: PAGE, offset: (page - 1) * PAGE });
  const when = (iso: string) => fmtDateWith(iso, tz, { weekday: "short", month: "short", day: "numeric" });
  return (
    <>
      {sp.sent && (
        <p className="rounded-2xl bg-ok-bg px-4 py-3 text-[13px] text-ok">Request {sp.sent} sent. You&apos;ll see here when it&apos;s booked.</p>
      )}
      <div className={frame}>
        {data.items.length === 0 ? (
          <p className="p-6 text-[13px] text-muted">
            No requests yet.{" "}
            <Link href={`/portal/${slug}/request`} className="font-medium text-brand hover:underline">
              Request a shipment
            </Link>
          </p>
        ) : (
          <table className="w-full min-w-[720px] text-[13px]">
            <thead>
              <tr>
                <th className={th}>Request</th>
                <th className={th}>Pickup</th>
                <th className={th}>Delivery</th>
                <th className={th}>Status</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody>
              {data.items.map((r) => (
                <tr key={r.id} className="border-t border-line align-top first:border-t-0">
                  <td className="px-4 py-3">
                    <span className="font-medium">{r.number}</span>
                    <span className="block text-[12px] text-muted">
                      {r.customer_reference ? `Ref ${r.customer_reference} · ` : ""}
                      {r.weight_lb.toLocaleString("en-US")} lb
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    {r.pickup.city}, {r.pickup.region}
                    <span className="num block text-[12px] text-muted">
                      {when(r.pickup.window_start)}, {fmtWindow(r.pickup.window_start, r.pickup.window_end, tz)}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    {r.delivery.name}
                    <span className="block text-[12px] text-muted">
                      {r.delivery.city}, {r.delivery.region} · {when(r.delivery.window_start)}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span className={clsx("rounded-full px-2.5 py-1 text-[11.5px] font-medium", BOOKING[r.status]?.cls)}>
                      {BOOKING[r.status]?.label ?? r.status}
                    </span>
                    {r.decision_note && <span className="mt-1.5 block max-w-[240px] text-[12px] text-muted">“{r.decision_note}”</span>}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {r.shipment_id ? (
                      <Link href={`/portal/${slug}/shipments/${r.shipment_id}`} className="font-mono font-medium text-brand hover:underline">
                        {r.shipment_number}
                      </Link>
                    ) : r.status === "pending" ? (
                      <CancelBooking slug={slug} id={r.id} number={r.number} />
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Pager slug={slug} sp={sp} total={data.total} page={page} />
      </div>
    </>
  );
}

async function Stock({ slug, sp }: { slug: string; sp: SP }) {
  const low = sp.view === "low";
  const rows = await portalApi.stock(slug, { q: sp.q, low_stock: low || undefined });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Chips
          slug={slug}
          sp={sp}
          views={[
            { key: "all", label: "All products" },
            { key: "low", label: "Running low" },
          ]}
          current={low ? "low" : "all"}
        />
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <SearchBox slug={slug} sp={sp} placeholder="SKU, name or barcode" />
          <CsvLink
            href={`/portal/${slug}/files/stock.csv?${new URLSearchParams({ ...(low ? { low_stock: "true" } : {}), ...(sp.q ? { q: sp.q } : {}) })}`}
          />
        </div>
      </div>
      <div className={frame}>
        {rows.length === 0 ? (
          <p className="p-6 text-[13px] text-muted">{sp.q || low ? "No products match." : "No products stored here yet."}</p>
        ) : (
          <table className="w-full min-w-[720px] text-[13px]">
            <thead>
              <tr>
                <th className={th}>Product</th>
                <th className={clsx(th, "text-right")}>On hand</th>
                <th className={clsx(th, "text-right")}>On open orders</th>
                <th className={clsx(th, "text-right")}>Available</th>
                <th className={th}>Where</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.sku} className="border-t border-line first:border-t-0">
                  <td className="px-4 py-3">
                    <span className="font-medium">{p.name}</span>
                    <span className="block font-mono text-[12px] text-muted">{p.sku}</span>
                  </td>
                  <td className="num px-4 py-3 text-right">{p.on_hand}</td>
                  <td className="num px-4 py-3 text-right">{p.reserved}</td>
                  <td className="num px-4 py-3 text-right">
                    <span className={clsx("font-medium", p.low_stock && "text-warn")}>{p.available}</span>
                    {p.low_stock && (
                      <span className="flex items-center justify-end gap-1 text-[11.5px] text-warn">
                        <AlertTriangle size={12} /> at or below {p.low_stock_at}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-[12.5px] text-ink-2">
                    {p.is_kit ? (
                      "Kit: made from its parts"
                    ) : p.warehouses.length ? (
                      p.warehouses.map((w) => `${w.warehouse} · ${w.on_hand}`).join(", ")
                    ) : (
                      <span className="text-muted">None in stock</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

export default async function PortalHome({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SP> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const tab = TABS.some((t) => t.key === sp.tab) ? sp.tab! : "shipments";
  const tz = await getTimeZone();
  const [me, o] = await Promise.all([portalApi.me(slug), portalApi.overview(slug)]);
  if (me.slug !== slug) redirect(`/portal/${me.slug}`); // signed in to another company's portal
  return (
    <main className="mx-auto w-full max-w-[1080px] space-y-6" style={brandStyle(me.brand.color)}>
      <PortalHeader me={me} />
      <section className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Summary">
        <Stat label="On the way" value={String(o.active_shipments)} />
        <Stat
          label="Delivered, 30 days"
          value={String(o.delivered_30d)}
          hint={o.on_time_30d != null ? `${Math.round(o.on_time_30d * 100)}% within the window` : undefined}
        />
        <Stat label="Orders waiting to ship" value={String(o.open_orders)} />
        <Stat
          label="Products running low"
          value={String(o.low_stock)}
          hint={`of ${o.products} product${o.products === 1 ? "" : "s"}`}
          tone={o.low_stock ? "warn" : undefined}
        />
      </section>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav className="flex gap-1 rounded-full bg-panel-2 p-1 sm:w-fit" aria-label="Portal sections">
          {TABS.map((t) => (
            <Link
              key={t.key}
              href={href(slug, { tab: t.key })}
              aria-current={tab === t.key ? "page" : undefined}
              className={clsx(
                "flex-1 rounded-full px-4 py-1.5 text-center text-[13px] font-medium sm:flex-none",
                tab === t.key ? "bg-white text-ink shadow-card" : "text-ink-2 hover:text-ink",
              )}
            >
              {t.label}
              {t.key === "requests" && o.pending_requests > 0 && <span className="num ml-1.5 text-muted">{o.pending_requests}</span>}
            </Link>
          ))}
        </nav>
        <Link
          href={`/portal/${slug}/request`}
          className="flex h-9 items-center gap-1.5 rounded-full bg-brand px-4 text-[13px] font-medium text-white hover:bg-brand-600"
        >
          <Plus size={15} /> Request a shipment
        </Link>
      </div>
      <section className="space-y-3">
        {tab === "shipments" && <Shipments slug={slug} sp={{ ...sp, tab }} tz={tz} />}
        {tab === "orders" && <Orders slug={slug} sp={{ ...sp, tab }} tz={tz} />}
        {tab === "stock" && <Stock slug={slug} sp={{ ...sp, tab }} />}
        {tab === "requests" && <Requests slug={slug} sp={{ ...sp, tab }} tz={tz} />}
      </section>
      <PortalSupport brand={me.brand} company={me.company} />
    </main>
  );
}
