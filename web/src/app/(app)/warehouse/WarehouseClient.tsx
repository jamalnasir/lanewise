"use client";

import { ArrowLeftRight, ClipboardCheck, PackagePlus, Plus, SlidersHorizontal, Warehouse as WarehouseIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";

import { Dialog } from "@/components/fleet/DriverForm";
import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";
import type { BinT, ProductT, WarehouseT } from "@/lib/api";

import { KitButton } from "./KitDialog";
import {
  addBinsAction,
  adjustAction,
  binsAction,
  createProductAction,
  createWarehouseAction,
  lookupProductsAction,
  receiveAction,
  startCountAction,
  transferAction,
  updateWarehouseAction,
} from "./actions";

type Option = { id: string; name: string };

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[12px] text-muted">{hint}</span>}
    </label>
  );
}

export function useBins(warehouseId: string) {
  const [bins, setBins] = useState<BinT[]>([]);
  useEffect(() => {
    if (!warehouseId) return;
    let live = true;
    binsAction(warehouseId).then((r) => live && r.ok && setBins(r.data));
    return () => {
      live = false;
    };
  }, [warehouseId]);
  return bins;
}

// ---------------------------------------------------------------- products

export function AddProductButton({ customers, defaultCustomer }: { customers: Option[]; defaultCustomer?: string }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <Button className="h-10" onClick={() => setOpen(true)} disabled={!customers.length}>
        <Plus size={16} /> Add product
      </Button>
      {open && (
        <Dialog title="Add a product" onClose={() => setOpen(false)}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const s = (k: string) => String(f.get(k) ?? "").trim();
              setError(null);
              start(async () => {
                const r = await createProductAction({
                  customer_id: s("customer_id"),
                  sku: s("sku"),
                  name: s("name"),
                  barcode: s("barcode"),
                  weight_lb: s("weight_lb") || "0",
                  length_in: s("length_in") || "0",
                  width_in: s("width_in") || "0",
                  height_in: s("height_in") || "0",
                  unit_value: s("unit_value") || "0",
                  hs_code: s("hs_code"),
                  origin_country: s("origin_country").toUpperCase(),
                  low_stock_at: Number(s("low_stock_at") || 0),
                });
                if (r.ok) {
                  toast(`${r.data.sku} added`, "Receive stock into a bin to start using it.");
                  setOpen(false);
                } else setError(r.error);
              });
            }}
          >
            {error && <Notice tone="bad">{error}</Notice>}
            <Field label="Customer" hint="Whose stock this is. Store orders match products by SKU, for the store's customer.">
              <select name="customer_id" required defaultValue={defaultCustomer || customers[0]?.id} className={inputClass}>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="SKU">
                <input name="sku" required maxLength={64} className={`${inputClass} font-mono`} />
              </Field>
              <Field label="Barcode (UPC/EAN)">
                <input name="barcode" maxLength={64} className={`${inputClass} font-mono`} />
              </Field>
              <div className="col-span-2">
                <Field label="Name">
                  <input name="name" required maxLength={200} className={inputClass} />
                </Field>
              </div>
              <Field label="Weight (lb)">
                <input name="weight_lb" type="number" step="0.001" min={0} className={inputClass} />
              </Field>
              <Field label="Value per unit ($)">
                <input name="unit_value" type="number" step="0.01" min={0} className={inputClass} />
              </Field>
              <div className="col-span-2 grid grid-cols-3 gap-3">
                {(["length_in", "width_in", "height_in"] as const).map((k, i) => (
                  <Field key={k} label={`${["Length", "Width", "Height"][i]} (in)`}>
                    <input name={k} type="number" step="0.1" min={0} className={inputClass} />
                  </Field>
                ))}
              </div>
              <Field label="HS code" hint="For customs on international orders">
                <input name="hs_code" maxLength={10} pattern="[0-9.]*" className={inputClass} />
              </Field>
              <Field label="Made in (country)">
                <input name="origin_country" maxLength={2} pattern="[A-Za-z]{2}" placeholder="US" className={`${inputClass} uppercase`} />
              </Field>
              <Field label="Low-stock alert at" hint="Flag it when available drops to this">
                <input name="low_stock_at" type="number" min={0} defaultValue={0} className={inputClass} />
              </Field>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={pending}>
                Add product
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

// ---------------------------------------------------------------- receiving

export function ReceiveButton({ warehouses, customer }: { warehouses: WarehouseT[]; customer?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" className="h-10" onClick={() => setOpen(true)} disabled={!warehouses.length}>
        <PackagePlus size={16} /> Receive stock
      </Button>
      {open && <ReceiveDialog warehouses={warehouses} customer={customer} onClose={() => setOpen(false)} />}
    </>
  );
}

type RecvLine = { product: ProductT; bin_id: string; quantity: number };

function ReceiveDialog({ warehouses, customer, onClose }: { warehouses: WarehouseT[]; customer?: string; onClose: () => void }) {
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id ?? "");
  const bins = useBins(warehouseId);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<ProductT[]>([]);
  const [lines, setLines] = useState<RecvLine[]>([]);
  const [reference, setReference] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const search = (value: string) => {
    setQ(value);
    if (value.trim().length < 2) return setFound([]);
    start(async () => {
      const r = await lookupProductsAction(value.trim(), customer);
      if (r.ok) setFound(r.data.items);
    });
  };

  return (
    <Dialog title="Receive stock" onClose={onClose} wide>
      <div className="space-y-4">
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Warehouse">
            <select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} className={inputClass}>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} · {w.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Reference" hint="Purchase order, ASN or carrier reference">
            <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} className={inputClass} />
          </Field>
        </div>
        <Field label="Add products" hint="Type a SKU or name, or scan a barcode">
          <input value={q} onChange={(e) => search(e.target.value)} className={inputClass} placeholder="SKU, name or barcode" />
        </Field>
        {found.length > 0 && (
          <ul className="max-h-40 overflow-y-auto rounded-2xl border border-line">
            {found.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className="flex w-full items-center justify-between px-3 py-2 text-left text-[13px] hover:bg-panel"
                  onClick={() => {
                    setLines((ls) => [...ls, { product: p, bin_id: bins[0]?.id ?? "", quantity: 1 }]);
                    setQ("");
                    setFound([]);
                  }}
                >
                  <span>
                    <span className="font-medium">{p.sku}</span> <span className="text-muted">{p.name}</span>
                  </span>
                  <span className="text-[12px] text-muted">{p.customer_name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {lines.length > 0 && (
          <table className="w-full text-[13px]">
            <thead>
              <tr className="eyebrow text-left">
                <th className="pb-2 font-medium">Product</th>
                <th className="pb-2 font-medium">Into bin</th>
                <th className="pb-2 text-right font-medium">Quantity</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i} className="border-t border-line">
                  <td className="py-2">
                    <span className="font-medium">{l.product.sku}</span> <span className="text-muted">{l.product.customer_name}</span>
                  </td>
                  <td>
                    <select
                      value={l.bin_id}
                      onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, bin_id: e.target.value } : x)))}
                      className="h-9 rounded-lg border border-line px-2 font-mono text-[12.5px]"
                    >
                      {bins.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.code}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="text-right">
                    <input
                      type="number"
                      min={1}
                      value={l.quantity}
                      onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, quantity: Number(e.target.value) } : x)))}
                      className="h-9 w-24 rounded-lg border border-line px-2 text-right"
                    />
                  </td>
                  <td className="pl-2 text-right">
                    <button
                      type="button"
                      className="text-[12px] text-muted hover:text-bad"
                      onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {bins.length === 0 && <p className="text-[12.5px] text-warn">This warehouse has no bins yet: add some in the Setup tab.</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={pending || !lines.length || lines.some((l) => !l.bin_id || l.quantity < 1)}
            onClick={() =>
              start(async () => {
                const r = await receiveAction({
                  reference,
                  lines: lines.map((l) => ({ product_id: l.product.id, bin_id: l.bin_id, quantity: l.quantity })),
                });
                if (r.ok) {
                  toast(`${r.data.units} unit${r.data.units === 1 ? "" : "s"} received`);
                  onClose();
                } else setError(r.error);
              })
            }
          >
            <PackagePlus size={16} /> Receive {lines.reduce((n, l) => n + (l.quantity || 0), 0)} units
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- adjust and transfer

export function StockActions({ product, warehouses }: { product: ProductT; warehouses: WarehouseT[] }) {
  const [mode, setMode] = useState<"adjust" | "transfer" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id ?? "");
  const bins = useBins(mode ? warehouseId : "");
  const close = () => {
    setMode(null);
    setError(null);
  };
  if (product.is_kit) {
    // A kit has no stock of its own: only its parts are adjusted or moved.
    return (
      <span className="flex justify-end gap-1">
        <KitButton product={product} />
      </span>
    );
  }
  return (
    <span className="flex justify-end gap-1">
      {!product.on_hand && <KitButton product={product} />}
      <button type="button" title="Adjust" onClick={() => setMode("adjust")} className="rounded-full p-1.5 text-muted hover:bg-panel hover:text-ink">
        <SlidersHorizontal size={15} />
      </button>
      <button
        type="button"
        title="Move between bins"
        onClick={() => setMode("transfer")}
        disabled={!product.on_hand}
        className="rounded-full p-1.5 text-muted hover:bg-panel hover:text-ink disabled:opacity-30"
      >
        <ArrowLeftRight size={15} />
      </button>
      {mode && (
        <Dialog title={mode === "adjust" ? `Adjust ${product.sku}` : `Move ${product.sku}`} onClose={close}>
          <form
            className="space-y-4 text-left"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              setError(null);
              start(async () => {
                const r =
                  mode === "adjust"
                    ? await adjustAction({
                        product_id: product.id,
                        bin_id: String(f.get("bin_id")),
                        quantity: Number(f.get("quantity")),
                        reason: String(f.get("reason")).trim(),
                      })
                    : await transferAction({
                        product_id: product.id,
                        from_bin_id: String(f.get("from_bin_id")),
                        to_bin_id: String(f.get("to_bin_id")),
                        quantity: Number(f.get("quantity")),
                      });
                if (r.ok) {
                  toast(mode === "adjust" ? "Stock adjusted" : "Stock moved");
                  close();
                } else setError(r.error);
              });
            }}
          >
            {error && <Notice tone="bad">{error}</Notice>}
            {warehouses.length > 1 && (
              <Field label="Warehouse">
                <select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} className={inputClass}>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {mode === "adjust" ? (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Bin">
                    <select name="bin_id" required className={`${inputClass} font-mono`}>
                      {bins.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.code} {product.bins.find((x) => x.bin_id === b.id) ? `(${product.bins.find((x) => x.bin_id === b.id)?.quantity})` : ""}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Change" hint="-2 takes two away, 3 adds three">
                    <input name="quantity" type="number" required className={inputClass} />
                  </Field>
                </div>
                <Field label="Reason" hint="Kept in the stock ledger">
                  <input name="reason" required maxLength={200} placeholder="Damaged, lost, found, correction…" className={inputClass} />
                </Field>
              </>
            ) : (
              <div className="grid grid-cols-3 gap-3">
                <Field label="From">
                  <select name="from_bin_id" required className={`${inputClass} font-mono`}>
                    {product.bins
                      .filter((b) => bins.some((x) => x.id === b.bin_id))
                      .map((b) => (
                        <option key={b.bin_id} value={b.bin_id}>
                          {b.bin_code} ({b.quantity})
                        </option>
                      ))}
                  </select>
                </Field>
                <Field label="To">
                  <select name="to_bin_id" required className={`${inputClass} font-mono`}>
                    {bins.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.code}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Quantity">
                  <input name="quantity" type="number" min={1} required className={inputClass} />
                </Field>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={pending}>
                {mode === "adjust" ? "Adjust" : "Move"}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </span>
  );
}

// ---------------------------------------------------------------- counts

export function StartCountButton({ warehouse }: { warehouse: WarehouseT }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="primary"
      disabled={pending || warehouse.bins_due === 0}
      onClick={() =>
        start(async () => {
          const r = await startCountAction(warehouse.id);
          if (r.ok) router.push(`/warehouse/counts/${r.data.id}`);
          else toast("Couldn't start a count", r.error);
        })
      }
    >
      <ClipboardCheck size={15} /> Count {Math.min(warehouse.bins_due, 200)} due bin{warehouse.bins_due === 1 ? "" : "s"}
    </Button>
  );
}

// ---------------------------------------------------------------- setup

export function SetupPanel({ warehouses, locations, canAdmin }: { warehouses: WarehouseT[]; locations: Option[]; canAdmin: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const free = locations.filter((l) => !warehouses.some((w) => w.location_id === l.id));
  return (
    <div className="space-y-5">
      {error && <Notice tone="bad">{error}</Notice>}
      {warehouses.map((w) => (
        <section key={w.id} className="space-y-4 rounded-3xl bg-panel p-5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-ink text-white">
              <WarehouseIcon size={18} />
            </span>
            <span>
              <span className="block font-medium">
                {w.code} · {w.name}
              </span>
              <span className="block text-[12px] text-muted">
                {w.address || "No address"} · {w.bins} bin{w.bins === 1 ? "" : "s"}
              </span>
            </span>
            {canAdmin && (
              <label className="ml-auto flex items-center gap-2 text-[12.5px] text-ink-2">
                Count every bin every
                <input
                  type="number"
                  min={0}
                  max={730}
                  defaultValue={w.count_every_days}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (v === w.count_every_days) return;
                    start(async () => {
                      const r = await updateWarehouseAction(w.id, v);
                      toast(r.ok ? "Count schedule saved" : "Couldn't save", r.ok ? undefined : r.error);
                    });
                  }}
                  className="h-9 w-20 rounded-lg border border-line bg-white px-2 text-right"
                />
                days
              </label>
            )}
          </div>
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              setError(null);
              start(async () => {
                const r = await addBinsAction(w.id, {
                  prefix: String(f.get("prefix")).trim().toUpperCase(),
                  start: Number(f.get("start")),
                  end: Number(f.get("end")),
                  zone: String(f.get("zone")).trim(),
                });
                if (r.ok) toast(`${r.data.length} bin${r.data.length === 1 ? "" : "s"} added`);
                else setError(r.error);
              });
            }}
          >
            <Field label="Bin prefix">
              <input name="prefix" defaultValue="A-01-" maxLength={24} className={`${inputClass} w-32 font-mono`} />
            </Field>
            <Field label="From">
              <input name="start" type="number" min={0} defaultValue={1} className={`${inputClass} w-20`} />
            </Field>
            <Field label="To">
              <input name="end" type="number" min={0} defaultValue={20} className={`${inputClass} w-20`} />
            </Field>
            <Field label="Zone (optional)">
              <input name="zone" maxLength={40} className={`${inputClass} w-36`} />
            </Field>
            <Button type="submit" disabled={pending} className="h-10">
              <Plus size={15} /> Add bins
            </Button>
          </form>
        </section>
      ))}
      {canAdmin && (
        <form
          className="flex flex-wrap items-end gap-3 rounded-3xl border border-dashed border-line-strong p-5"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            setError(null);
            start(async () => {
              const r = await createWarehouseAction({
                location_id: String(f.get("location_id")),
                code: String(f.get("code")).trim().toUpperCase(),
                count_every_days: Number(f.get("count_every_days")),
              });
              if (r.ok) toast(`Warehouse ${r.data.code} set up`, "Add its bins next.");
              else setError(r.error);
            });
          }}
        >
          <Field label="Location" hint={free.length ? undefined : "Add a location in Settings › Organization first"}>
            <select name="location_id" required className={`${inputClass} w-56`} disabled={!free.length}>
              {free.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Short code">
            <input
              name="code"
              required
              maxLength={12}
              pattern="[A-Za-z0-9-]+"
              placeholder="OAK"
              className={`${inputClass} w-28 font-mono uppercase`}
            />
          </Field>
          <Field label="Count every (days)">
            <input name="count_every_days" type="number" min={0} max={730} defaultValue={90} className={`${inputClass} w-28`} />
          </Field>
          <Button type="submit" variant="primary" disabled={pending || !free.length} className="h-10">
            <WarehouseIcon size={15} /> Set up a warehouse
          </Button>
        </form>
      )}
    </div>
  );
}
