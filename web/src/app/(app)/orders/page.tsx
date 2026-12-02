import { Plug, Search } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { ButtonLink, TabLink } from "@/components/ui";
import { api, getMe, type Me, type OrderPage, type SalesChannels, type WarehouseT } from "@/lib/api";
import { canOperate, isAdmin } from "@/lib/roles";

import { ChannelMark } from "../settings/integrations/IntegrationsManager";
import { OrdersTable } from "./OrdersTable";

export const metadata = { title: "Orders" };

const tabs = [
  { key: "open", label: "To ship" },
  { key: "shipped", label: "Shipped" },
  { key: "closed", label: "Closed in store" },
  { key: "all", label: "All" },
] as const;

function href(status: string, q?: string) {
  const qs = new URLSearchParams();
  if (status !== "open") qs.set("status", status);
  if (q) qs.set("q", q);
  const s = qs.toString();
  return `/orders${s ? `?${s}` : ""}`;
}

export default async function OrdersPage({ searchParams }: { searchParams: Promise<{ status?: string; q?: string }> }) {
  const sp = await searchParams;
  const status = tabs.some((t) => t.key === sp.status) ? sp.status! : "open";

  let me: Me;
  let data: OrderPage;
  let stores: SalesChannels;
  let warehouses: WarehouseT[];
  try {
    [me, data, stores, warehouses] = await Promise.all([
      getMe(),
      api.orders({ status: status === "all" ? undefined : status, q: sp.q, limit: 100 }),
      api.salesChannels(),
      api.warehouses(),
    ]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Operations / Orders" title="Orders" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const counts = { ...data.counts, all: data.counts.open + data.counts.shipped + data.counts.closed };
  const synced = stores.channels
    .map((s) => s.last_synced_at)
    .filter(Boolean)
    .sort()
    .at(-1);

  return (
    <>
      <Topbar
        breadcrumb="Operations / Orders"
        title="Orders"
        subtitle={
          stores.channels.length
            ? `From ${stores.channels.map((s) => s.name).join(", ")}${synced ? " · checked for new orders every few minutes" : ""}`
            : undefined
        }
        actions={
          <>
            <form action="/orders" className="relative hidden xl:block">
              {status !== "open" && <input type="hidden" name="status" value={status} />}
              <Search size={18} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
              <input
                name="q"
                defaultValue={sp.q}
                placeholder="Search orders, buyers, cities…"
                aria-label="Search orders"
                className="h-11 w-[300px] rounded-full bg-panel pr-5 pl-11 text-[13px] outline-none placeholder:text-faint focus:bg-white focus:ring-2 focus:ring-brand-200"
              />
            </form>
            {stores.channels.length > 0 && (
              <ButtonLink href="/settings/integrations">
                <Plug size={16} /> Stores
              </ButtonLink>
            )}
          </>
        }
      />

      {stores.channels.length === 0 && data.counts.open + data.counts.shipped + data.counts.closed === 0 ? (
        <div className="flex flex-col items-center rounded-3xl bg-panel px-8 py-16 text-center">
          <ChannelMark size={56} />
          <p className="mt-4 text-[16px] font-medium">Ship your store&apos;s orders from here</p>
          <p className="mt-1 max-w-md text-[13px] text-muted">
            Connect a Shopify, WooCommerce or Magento store and its orders waiting to ship show up here. Turn one into a
            shipment, buy the label, and the tracking number goes back to the store.
          </p>
          {isAdmin(me.role) ? (
            <ButtonLink href="/settings/integrations" variant="primary" className="mt-6">
              <Plug size={17} /> Connect a store
            </ButtonLink>
          ) : (
            <p className="mt-4 text-[12px] text-muted">Ask an owner or admin to connect your store.</p>
          )}
        </div>
      ) : (
        <>
          <div className="mb-5 flex items-end justify-between border-b border-line">
            <nav className="flex gap-9" aria-label="Order views">
              {tabs.map((t) => (
                <TabLink key={t.key} href={href(t.key, sp.q)} active={status === t.key} count={counts[t.key]}>
                  {t.label}
                </TabLink>
              ))}
            </nav>
            {sp.q && (
              <Link href={href(status)} className="mb-2.5 flex h-9 items-center gap-2 rounded-full bg-ink px-4 text-[12.5px] text-white">
                “{sp.q}” <span className="text-white/60">✕</span>
              </Link>
            )}
          </div>
          <OrdersTable items={data.items} canShip={canOperate(me.role)} warehouses={warehouses} />
          {data.total > data.items.length && (
            <p className="mt-4 px-2 text-[12.5px] text-muted">
              Showing the latest {data.items.length} of {data.total} orders. Search to find older ones.
            </p>
          )}
        </>
      )}
    </>
  );
}
