import clsx from "clsx";
import { ArrowRight, Search } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { Pill, TabLink } from "@/components/ui";
import {
  api,
  getMe,
  type Company,
  type CountT,
  type CustomerPage,
  type InventorySummaryT,
  type Me,
  type MovementPageT,
  type PickListT,
  type ProductPageT,
  type WarehouseT,
} from "@/lib/api";
import { fmtDateWith, fmtInt } from "@/lib/format";
import { canOperate, isAdmin } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { ExportProductsMenu } from "./ExportProducts";
import { ImportProductsButton } from "./ImportProducts";
import { AddProductButton, ReceiveButton, SetupPanel, StartCountButton, StockActions } from "./WarehouseClient";

export const metadata = { title: "Warehouse" };

const TABS = [
  { key: "stock", label: "Stock" },
  { key: "picks", label: "Pick lists" },
  { key: "counts", label: "Cycle counts" },
  { key: "movements", label: "Movements" },
  { key: "setup", label: "Setup" },
] as const;
type Tab = (typeof TABS)[number]["key"];

const KIND: Record<string, string> = {
  receive: "Received",
  adjust: "Adjusted",
  transfer: "Moved",
  pick: "Picked",
  unpick: "Put back",
  count: "Count",
};

const card = "rounded-3xl bg-panel p-1.5";
const table = "w-full border-separate border-spacing-0 text-left text-[13px]";
const td = (i: number, n: number) =>
  clsx(
    "bg-white py-3 align-middle",
    i > 0 && "border-t border-line",
    i === 0 && "first:rounded-tl-2xl last:rounded-tr-2xl",
    i === n - 1 && "first:rounded-bl-2xl last:rounded-br-2xl",
  );

export default async function WarehousePage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; customer?: string; q?: string; low?: string }>;
}) {
  const sp = await searchParams;
  const tab: Tab = TABS.some((t) => t.key === sp.tab) ? (sp.tab as Tab) : "stock";
  const customer = sp.customer || undefined;

  let me: Me;
  let summary: InventorySummaryT;
  let warehouses: WarehouseT[];
  let customers: CustomerPage;
  try {
    [me, summary, warehouses, customers] = await Promise.all([getMe(), api.inventorySummary(customer), api.warehouses(), api.customers(200)]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Operations / Warehouse" title="Warehouse" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const tz = await getTimeZone();
  const options = customers.items.map((c) => ({ id: c.id, name: c.name }));
  const canWork = canOperate(me.role);
  const href = (t: Tab) => `/warehouse?${new URLSearchParams({ tab: t, ...(customer ? { customer } : {}) })}`;

  let products: ProductPageT | null = null;
  let picks: PickListT[] = [];
  let counts: CountT[] = [];
  let ledger: MovementPageT | null = null;
  let company: Company | null = null;
  if (tab === "stock") products = await api.products({ customer_id: customer, q: sp.q, low_stock: sp.low === "1", limit: 100 });
  if (tab === "picks") picks = await api.pickLists("all");
  if (tab === "counts") counts = await api.cycleCounts();
  if (tab === "movements") ledger = await api.movements({ customer_id: customer, limit: 100 });
  if (tab === "setup") company = await api.company();

  const tiles = [
    { label: "Units on hand", value: fmtInt(summary.units_on_hand), note: `${summary.products} products` },
    {
      label: "Low stock",
      value: fmtInt(summary.low_stock),
      note: "at or below their alert",
      warn: summary.low_stock > 0,
      href: `/warehouse?tab=stock&low=1${customer ? `&customer=${customer}` : ""}`,
    },
    { label: "Pick lists in progress", value: fmtInt(summary.open_pick_lists), note: "to pick or pack", href: href("picks") },
    { label: "Bins due for counting", value: fmtInt(summary.bins_due), note: "on each warehouse's schedule", href: href("counts") },
    {
      label: "Count accuracy",
      value: summary.count_accuracy === null ? "—" : `${Math.round(summary.count_accuracy * 1000) / 10}%`,
      note: summary.lines_counted ? `${summary.lines_counted} lines counted, 90 days` : "No counts yet",
    },
  ];

  return (
    <>
      <Topbar
        breadcrumb="Operations / Warehouse"
        title="Warehouse"
        subtitle={warehouses.length ? warehouses.map((w) => `${w.code} · ${w.name}`).join("  ·  ") : "Set up a warehouse to start"}
        actions={
          <>
            <form action="/warehouse" className="hidden items-center gap-2 xl:flex">
              <input type="hidden" name="tab" value={tab === "movements" ? "movements" : "stock"} />
              <select
                name="customer"
                defaultValue={customer ?? ""}
                className="h-11 rounded-full bg-panel px-4 text-[13px] outline-none"
                aria-label="Customer"
              >
                <option value="">All customers</option>
                {options.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <span className="relative">
                <Search size={17} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
                <input
                  name="q"
                  defaultValue={sp.q}
                  placeholder="SKU, name or barcode"
                  aria-label="Search products"
                  className="h-11 w-[220px] rounded-full bg-panel pr-4 pl-10 text-[13px] outline-none focus:bg-white focus:ring-2 focus:ring-brand-200"
                />
              </span>
            </form>
            {tab === "stock" && <ExportProductsMenu customer={customer} q={sp.q} low={sp.low === "1"} />}
            {canWork && <ImportProductsButton customers={options} warehouses={warehouses} defaultCustomer={customer} />}
            {canWork && <AddProductButton customers={options} defaultCustomer={customer} />}
            {canWork && <ReceiveButton warehouses={warehouses} customer={customer} />}
          </>
        }
      />

      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {tiles.map((t) => {
          const body = (
            <>
              <p className="eyebrow">{t.label}</p>
              <p className={clsx("num mt-2 text-[28px] leading-none font-light tracking-[-0.02em]", t.warn && "text-warn")}>{t.value}</p>
              <p className="mt-1.5 text-[12px] text-muted">{t.note}</p>
            </>
          );
          return t.href ? (
            <Link key={t.label} href={t.href} className="rounded-3xl bg-panel p-5 transition-colors hover:bg-panel-2">
              {body}
            </Link>
          ) : (
            <div key={t.label} className="rounded-3xl bg-panel p-5">
              {body}
            </div>
          );
        })}
      </div>

      <nav className="mb-5 flex gap-9 border-b border-line" aria-label="Warehouse views">
        {TABS.map((t) => (
          <TabLink key={t.key} href={href(t.key)} active={tab === t.key}>
            {t.label}
          </TabLink>
        ))}
      </nav>

      {tab === "stock" && products && (
        <div className={card}>
          <table className={table}>
            <thead>
              <tr className="eyebrow whitespace-nowrap">
                <th className="py-3.5 pl-5 font-medium">Product</th>
                <th className="py-3.5 font-medium">Customer</th>
                <th className="py-3.5 font-medium">Bins</th>
                <th className="py-3.5 text-right font-medium">On hand</th>
                <th className="py-3.5 text-right font-medium" title="Sold on open store orders, not picked yet">
                  Reserved
                </th>
                <th className="py-3.5 text-right font-medium" title="What stores may still sell">
                  Available
                </th>
                <th className="py-3.5 pr-4" />
              </tr>
            </thead>
            <tbody>
              {products.items.map((p, i) => (
                <tr key={p.id}>
                  <td className={clsx(td(i, products.items.length), "pl-5")}>
                    <p className="flex items-center gap-1.5 font-medium">
                      {p.sku}
                      {p.is_kit && <Pill tone="brand">Kit</Pill>}
                    </p>
                    <p className="max-w-[280px] truncate text-[12px] text-muted">
                      {p.name}
                      {p.barcode && ` · ${p.barcode}`}
                    </p>
                  </td>
                  <td className={td(i, products.items.length)}>{p.customer_name}</td>
                  <td className={td(i, products.items.length)}>
                    {p.is_kit ? (
                      <span className="block max-w-[260px] text-[12px] text-ink-2" title="A kit's stock is what its parts can make">
                        {p.components.map((c) => `${c.quantity} × ${c.sku}`).join(" + ")}
                      </span>
                    ) : (
                    <span className="flex max-w-[260px] flex-wrap gap-1">
                      {p.bins.slice(0, 4).map((b) => (
                        <span key={b.bin_id} className="rounded-md bg-panel px-1.5 py-0.5 font-mono text-[11.5px]">
                          {b.warehouse_code}/{b.bin_code} · {b.quantity}
                        </span>
                      ))}
                      {p.bins.length > 4 && <span className="text-[12px] text-muted">+{p.bins.length - 4}</span>}
                      {p.bins.length === 0 && <span className="text-[12px] text-faint">None</span>}
                    </span>
                    )}
                  </td>
                  <td className={clsx(td(i, products.items.length), "num text-right")}>{fmtInt(p.on_hand)}</td>
                  <td className={clsx(td(i, products.items.length), "num text-right text-muted")}>{fmtInt(p.reserved)}</td>
                  <td className={clsx(td(i, products.items.length), "num text-right font-medium")}>
                    <span className="inline-flex items-center gap-2">
                      {p.low_stock && <Pill tone="warn">Low</Pill>}
                      {fmtInt(p.available)}
                    </span>
                  </td>
                  <td className={clsx(td(i, products.items.length), "pr-4")}>{canWork && <StockActions product={p} warehouses={warehouses} />}</td>
                </tr>
              ))}
              {products.items.length === 0 && (
                <tr>
                  <td colSpan={7} className="rounded-2xl bg-white py-12 text-center text-muted">
                    {sp.q || sp.low ? "No products match." : "No products yet. Add one, then receive stock into a bin."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === "picks" && (
        <div className={card}>
          <table className={table}>
            <thead>
              <tr className="eyebrow whitespace-nowrap">
                <th className="py-3.5 pl-5 font-medium">Pick list</th>
                <th className="py-3.5 font-medium">Order</th>
                <th className="py-3.5 font-medium">Customer</th>
                <th className="py-3.5 text-right font-medium">Picked</th>
                <th className="py-3.5 pl-6 font-medium">Status</th>
                <th className="py-3.5 pr-5" />
              </tr>
            </thead>
            <tbody>
              {picks.map((pl, i) => (
                <tr key={pl.id}>
                  <td className={clsx(td(i, picks.length), "pl-5")}>
                    <p className="font-medium">{pl.number}</p>
                    <p className="text-[12px] text-muted">
                      {pl.warehouse_code} · {fmtDateWith(pl.created_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                    </p>
                  </td>
                  <td className={td(i, picks.length)}>
                    <p>{pl.order_number}</p>
                    <p className="text-[12px] text-muted">{pl.ship_to}</p>
                  </td>
                  <td className={td(i, picks.length)}>{pl.customer_name}</td>
                  <td className={clsx(td(i, picks.length), "num text-right")}>
                    {pl.units_picked}/{pl.units}
                  </td>
                  <td className={clsx(td(i, picks.length), "pl-6")}>
                    <Pill tone={pl.status === "packed" ? "ok" : pl.status === "cancelled" ? "neutral" : pl.status === "picked" ? "warn" : "brand"}>
                      {pl.status === "picked" ? "to pack" : pl.status}
                    </Pill>
                  </td>
                  <td className={clsx(td(i, picks.length), "pr-5 text-right")}>
                    <Link
                      href={`/warehouse/pick/${pl.id}`}
                      className="inline-flex items-center gap-1 text-[12.5px] font-medium text-brand hover:underline"
                    >
                      {["open", "picking"].includes(pl.status) ? "Pick" : pl.status === "picked" ? "Pack" : "Open"} <ArrowRight size={14} />
                    </Link>
                  </td>
                </tr>
              ))}
              {picks.length === 0 && (
                <tr>
                  <td colSpan={6} className="rounded-2xl bg-white py-12 text-center text-muted">
                    No pick lists yet. Start one from an order on the{" "}
                    <Link href="/orders" className="font-medium text-brand hover:underline">
                      Orders
                    </Link>{" "}
                    page.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === "counts" && (
        <div className="space-y-5">
          <div className="grid gap-3 md:grid-cols-2">
            {warehouses.map((w) => (
              <div key={w.id} className="flex items-center justify-between gap-3 rounded-3xl bg-panel p-5">
                <span>
                  <span className="block font-medium">
                    {w.code} · {w.name}
                  </span>
                  <span className="block text-[12.5px] text-muted">
                    {w.count_every_days ? `Every bin every ${w.count_every_days} days · ${w.bins_due} of ${w.bins} due` : "No count schedule"}
                  </span>
                </span>
                {canWork && <StartCountButton warehouse={w} />}
              </div>
            ))}
          </div>
          <div className={card}>
            <table className={table}>
              <thead>
                <tr className="eyebrow whitespace-nowrap">
                  <th className="py-3.5 pl-5 font-medium">Count</th>
                  <th className="py-3.5 font-medium">Bins</th>
                  <th className="py-3.5 text-right font-medium">Lines counted</th>
                  <th className="py-3.5 pl-6 font-medium">Status</th>
                  <th className="py-3.5 pr-5" />
                </tr>
              </thead>
              <tbody>
                {counts.map((c, i) => (
                  <tr key={c.id}>
                    <td className={clsx(td(i, counts.length), "pl-5")}>
                      <p className="font-medium">{c.number}</p>
                      <p className="text-[12px] text-muted">
                        {c.warehouse_code} · {fmtDateWith(c.created_at, tz, { month: "short", day: "numeric" })}
                      </p>
                    </td>
                    <td className={td(i, counts.length)}>{c.bins.length}</td>
                    <td className={clsx(td(i, counts.length), "num text-right")}>
                      {c.lines_counted}/{c.lines.length}
                    </td>
                    <td className={clsx(td(i, counts.length), "pl-6")}>
                      <Pill tone={c.status === "completed" ? "ok" : c.status === "open" ? "brand" : "neutral"}>{c.status}</Pill>
                    </td>
                    <td className={clsx(td(i, counts.length), "pr-5 text-right")}>
                      <Link
                        href={`/warehouse/counts/${c.id}`}
                        className="inline-flex items-center gap-1 text-[12.5px] font-medium text-brand hover:underline"
                      >
                        {c.status === "open" ? "Count" : "Results"} <ArrowRight size={14} />
                      </Link>
                    </td>
                  </tr>
                ))}
                {counts.length === 0 && (
                  <tr>
                    <td colSpan={5} className="rounded-2xl bg-white py-12 text-center text-muted">
                      No counts yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "movements" && ledger && (
        <div className={card}>
          <table className={table}>
            <thead>
              <tr className="eyebrow whitespace-nowrap">
                <th className="py-3.5 pl-5 font-medium">When</th>
                <th className="py-3.5 font-medium">What</th>
                <th className="py-3.5 font-medium">Product</th>
                <th className="py-3.5 font-medium">Bin</th>
                <th className="py-3.5 text-right font-medium">Change</th>
                <th className="py-3.5 text-right font-medium">Bin balance</th>
                <th className="py-3.5 pr-5 pl-6 font-medium">Why · who</th>
              </tr>
            </thead>
            <tbody>
              {ledger.items.map((m, i) => (
                <tr key={m.id}>
                  <td className={clsx(td(i, ledger.items.length), "pl-5 whitespace-nowrap text-muted")}>
                    {fmtDateWith(m.created_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                  </td>
                  <td className={td(i, ledger.items.length)}>{KIND[m.kind] ?? m.kind}</td>
                  <td className={td(i, ledger.items.length)}>
                    <span className="font-medium">{m.sku}</span>
                  </td>
                  <td className={clsx(td(i, ledger.items.length), "font-mono text-[12px]")}>
                    {m.warehouse_code}/{m.bin_code}
                  </td>
                  <td className={clsx(td(i, ledger.items.length), "num text-right font-medium", m.quantity > 0 ? "text-ok" : "text-bad")}>
                    {m.quantity > 0 ? `+${m.quantity}` : m.quantity}
                  </td>
                  <td className={clsx(td(i, ledger.items.length), "num text-right text-muted")}>{m.balance_after}</td>
                  <td className={clsx(td(i, ledger.items.length), "pr-5 pl-6 text-[12px] text-muted")}>
                    {[m.reason, m.reference, m.created_by_name].filter(Boolean).join(" · ")}
                  </td>
                </tr>
              ))}
              {ledger.items.length === 0 && (
                <tr>
                  <td colSpan={7} className="rounded-2xl bg-white py-12 text-center text-muted">
                    No stock has moved yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {ledger.total > ledger.items.length && (
            <p className="px-4 py-3 text-[12px] text-muted">
              Latest {ledger.items.length} of {ledger.total}.
            </p>
          )}
        </div>
      )}

      {tab === "setup" && company && (
        <SetupPanel warehouses={warehouses} locations={company.locations.map((l) => ({ id: l.id, name: l.name }))} canAdmin={isAdmin(me.role)} />
      )}
    </>
  );
}
