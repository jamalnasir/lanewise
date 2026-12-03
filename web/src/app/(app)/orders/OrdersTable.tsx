"use client";

import clsx from "clsx";
import { ArrowRight, CheckCircle2, Globe2, ListChecks, PackagePlus, RefreshCcw, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type FormEvent } from "react";

import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Button, Pill } from "@/components/ui";
import type { Order, WarehouseT } from "@/lib/api";
import { platformName } from "@/lib/channels";
import { fmtDate, fmtTime } from "@/lib/format";

import { createPickListAction } from "../warehouse/actions";
import { retryFulfillmentAction, shipOrderAction } from "./actions";

const money = (amount: string | number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(amount));

function ShipDialog({ order, onClose }: { order: Order; onClose: () => void }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const weight = Number(order.weight_lb);
  const international = order.ship_country !== "US";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const num = (k: string) => (String(f.get(k) ?? "").trim() ? String(f.get(k)) : null);
    setError(null);
    start(async () => {
      const r = await shipOrderAction(order.id, {
        weight_lb: num("weight_lb") ? Number(num("weight_lb")) : null,
        length_in: num("length_in"),
        width_in: num("width_in"),
        height_in: num("height_in"),
      });
      if (r.ok) {
        toast(`Shipment created for ${order.number}`, "Get rates and buy the label to ship it.");
        router.push(`/shipments/${r.shipmentId}`);
      } else setError(r.error);
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-labelledby="ship-title">
      <button className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <form onSubmit={submit} className="relative w-full max-w-[480px] space-y-4 rounded-[28px] bg-white p-7 shadow-pop">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="ship-title" className="text-[20px] font-medium tracking-[-0.02em]">
              Ship order {order.number}
            </h2>
            <p className="text-[13px] text-muted">
              To {order.ship_name || order.ship_company}, {order.ship_city} {order.ship_region} {order.ship_country}
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-2 hover:bg-panel" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {error && <Notice tone="bad">{error}</Notice>}

        <div className="grid grid-cols-4 gap-3">
          <label className="col-span-4 block">
            <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">Package weight (lb)</span>
            <input
              name="weight_lb"
              type="number"
              min={1}
              step={1}
              required={weight <= 0}
              defaultValue={weight > 0 ? Math.ceil(weight) : undefined}
              className={inputClass}
            />
            <span className="mt-1 block text-[12px] text-muted">
              {weight > 0 ? `${weight} lb from ${platformName(order.store_platform)}, rounded up. Add packaging if it's heavy.` : `${platformName(order.store_platform)} has no weight for these products.`}
            </span>
          </label>
          {(["length_in", "width_in", "height_in"] as const).map((k, i) => (
            <label key={k} className={clsx("block", i === 0 && "col-start-1")}>
              <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{["Length", "Width", "Height"][i]} (in)</span>
              <input name={k} type="number" min={1} max={200} step="0.1" className={inputClass} />
            </label>
          ))}
          <p className="col-span-4 -mt-1 text-[12px] text-muted">Optional. Carriers price larger boxes by size.</p>
        </div>

        {international && (
          <p className="flex items-start gap-2 rounded-xl bg-panel px-3.5 py-2.5 text-[12px] text-ink-2">
            <Globe2 size={15} className="mt-0.5 shrink-0 text-brand" />
            International order: the customs declaration is filled in from the order&apos;s products. Check it on the
            shipment before buying the label.
          </p>
        )}

        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={pending}>
            <PackagePlus size={16} /> {pending ? "Creating…" : "Create shipment"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function TrackingCell({ o }: { o: Order }) {
  const [pending, start] = useTransition();
  if (o.fulfillment_status === "sent") {
    return (
      <span className="flex items-center gap-1.5 text-[12px] text-ok">
        <CheckCircle2 size={14} /> Tracking sent to {platformName(o.store_platform)}
      </span>
    );
  }
  if (o.fulfillment_status === "failed") {
    return (
      <div className="max-w-[260px] space-y-1">
        <p className="flex items-start gap-1.5 text-[12px] text-bad">
          <TriangleAlert size={14} className="mt-0.5 shrink-0" />
          <span className="line-clamp-2" title={o.fulfillment_error}>
            {o.fulfillment_error || `${platformName(o.store_platform)} didn't accept the tracking number`}
          </span>
        </p>
        <button
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await retryFulfillmentAction(o.id);
              toast(r.ok ? `Tracking sent for ${o.number}` : `${platformName(o.store_platform)} still refused it`, r.ok ? undefined : r.error);
            })
          }
          className="flex items-center gap-1 text-[12px] font-medium text-brand hover:underline disabled:opacity-50"
        >
          <RefreshCcw size={13} /> {pending ? "Sending…" : "Try again"}
        </button>
      </div>
    );
  }
  if (o.fulfillment_error) {
    return <span className="text-[12px] text-warn">{o.fulfillment_error}</span>;
  }
  return <span className="text-[12px] text-faint">—</span>;
}

/** Pick the order in a warehouse: reserves its stock and opens the pick screen. */
function PickButton({ order, warehouses }: { order: Order; warehouses: WarehouseT[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [choosing, setChoosing] = useState(false);
  const pick = (warehouseId: string) =>
    start(async () => {
      const r = await createPickListAction(order.id, warehouseId);
      if (r.ok) router.push(`/warehouse/pick/${r.data.id}`);
      else toast("Can't pick this order yet", r.error);
    });
  if (choosing)
    return (
      <select
        autoFocus
        defaultValue=""
        onChange={(e) => e.target.value && pick(e.target.value)}
        onBlur={() => setChoosing(false)}
        className="h-8 rounded-full border border-line-strong bg-white px-3 text-[12.5px]"
        aria-label="Warehouse"
      >
        <option value="" disabled>
          Pick from…
        </option>
        {warehouses.map((w) => (
          <option key={w.id} value={w.id}>
            {w.code} · {w.name}
          </option>
        ))}
      </select>
    );
  return (
    <Button size="sm" disabled={pending} onClick={() => (warehouses.length === 1 ? pick(warehouses[0]!.id) : setChoosing(true))}>
      <ListChecks size={15} /> {pending ? "Reserving…" : "Pick"}
    </Button>
  );
}

export function OrdersTable({ items, canShip, warehouses = [] }: { items: Order[]; canShip: boolean; warehouses?: WarehouseT[] }) {
  const tz = useTimeZone();
  const [shipping, setShipping] = useState<Order | null>(null);

  if (items.length === 0) {
    return (
      <div className="rounded-3xl bg-panel px-8 py-14 text-center">
        <p className="text-[15px] font-medium">No orders here</p>
        <p className="mt-1 text-[13px] text-muted">New store orders appear a few minutes after they&apos;re placed.</p>
      </div>
    );
  }

  return (
    <>
      <div className="overflow-hidden rounded-3xl bg-panel p-1.5">
        <table className="w-full border-separate border-spacing-0 text-left">
          <thead>
            <tr className="eyebrow">
              <th className="py-4 pl-5 font-medium">Order</th>
              <th className="py-4 font-medium">Ship to</th>
              <th className="py-4 font-medium">Items</th>
              <th className="py-4 text-right font-medium">Weight</th>
              <th className="py-4 pl-6 font-medium">Shipment</th>
              <th className="py-4 pr-5 font-medium">Store</th>
            </tr>
          </thead>
          <tbody>
            {items.map((o, i) => {
              const qty = o.items.reduce((n, it) => n + it.quantity, 0);
              const td = clsx("bg-white py-4 align-middle", i === 0 && "first:rounded-tl-2xl last:rounded-tr-2xl", i === items.length - 1 && "first:rounded-bl-2xl last:rounded-br-2xl", i > 0 && "border-t border-line");
              return (
                <tr key={o.id}>
                  <td className={clsx(td, "pl-5")}>
                    <p className="font-medium">{o.number}</p>
                    <p className="text-[12px] text-muted">
                      {fmtDate(o.placed_at, tz)} · {fmtTime(o.placed_at, tz)} · {o.store_name}
                    </p>
                  </td>
                  <td className={td}>
                    <p className="text-[13px]">{o.ship_company || o.ship_name || "—"}</p>
                    <p className="flex items-center gap-1.5 text-[12px] text-muted">
                      {o.ship_city}
                      {o.ship_region ? `, ${o.ship_region}` : ""}
                      {o.ship_country !== "US" && <Pill tone="brand">{o.ship_country}</Pill>}
                    </p>
                  </td>
                  <td className={td}>
                    <p className="max-w-[240px] truncate text-[13px]" title={o.items.map((it) => `${it.quantity} × ${it.title}`).join("\n")}>
                      {o.items[0]?.title}
                      {o.items.length > 1 && <span className="text-muted"> +{o.items.length - 1} more</span>}
                    </p>
                    <p className="text-[12px] text-muted">
                      {qty} item{qty === 1 ? "" : "s"} · {money(o.total_amount, o.currency)}
                    </p>
                  </td>
                  <td className={clsx(td, "num text-right text-[13px] whitespace-nowrap")}>
                    {Number(o.weight_lb) > 0 ? `${Number(o.weight_lb)} lb` : <span className="text-warn">Not set</span>}
                  </td>
                  <td className={clsx(td, "pl-6")}>
                    {o.shipment_id ? (
                      <Link href={`/shipments/${o.shipment_id}`} className="group leading-tight">
                        <span className="flex items-center gap-1 font-medium text-brand group-hover:underline">
                          {o.shipment_number} <ArrowRight size={14} />
                        </span>
                        <span className="font-mono text-[11.5px] text-muted">{o.tracking_number || "No label yet"}</span>
                        {o.stock_short && (
                          <span className="mt-1 flex max-w-[260px] items-start gap-1.5 text-[12px] text-warn" title={o.stock_short}>
                            <TriangleAlert size={13} className="mt-0.5 shrink-0" />
                            <span className="line-clamp-2">Stock missing from the shelves</span>
                          </span>
                        )}
                      </Link>
                    ) : o.status === "open" && canShip ? (
                      <span className="flex flex-wrap gap-2">
                        {warehouses.length > 0 && <PickButton order={o} warehouses={warehouses} />}
                        <Button size="sm" variant="primary" onClick={() => setShipping(o)}>
                          <PackagePlus size={15} /> Create shipment
                        </Button>
                      </span>
                    ) : (
                      <span className="text-[12px] text-faint">{o.status === "closed" ? `Fulfilled in ${platformName(o.store_platform)}` : "—"}</span>
                    )}
                  </td>
                  <td className={clsx(td, "pr-5")}>
                    <TrackingCell o={o} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {shipping && <ShipDialog order={shipping} onClose={() => setShipping(null)} />}
    </>
  );
}
