"use client";

import clsx from "clsx";
import { ArrowRight, Download, FileSpreadsheet, FileUp, ShieldCheck, Undo2, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";

import { SheetDialog } from "@/components/customers/SheetDialog";
import { Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";
import type { ProductImportPreviewT, ProductImportResultT, ProductImportSettings, ProductImportTarget, WarehouseT } from "@/lib/api";

import { importProductsAction, previewProductImportAction } from "./actions";
import { RecentImports, useUndoImport } from "./ImportHistory";
import { useBins } from "./WarehouseClient";

type Option = { id: string; name: string };

const MAX_BYTES = 2 * 1024 * 1024;
const ACCEPT = ".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const TARGETS: { value: ProductImportTarget; label: string }[] = [
  { value: "skip", label: "Don't import" },
  { value: "sku", label: "SKU" },
  { value: "name", label: "Product name" },
  { value: "customer", label: "Customer (by name)" },
  { value: "barcode", label: "Barcode (UPC/EAN)" },
  { value: "quantity", label: "Opening stock (quantity)" },
  { value: "bin", label: "Bin" },
  { value: "low_stock_at", label: "Low-stock level" },
  { value: "weight_lb", label: "Weight (lb)" },
  { value: "length_in", label: "Length (in)" },
  { value: "width_in", label: "Width (in)" },
  { value: "height_in", label: "Height (in)" },
  { value: "unit_value", label: "Unit value ($)" },
  { value: "hs_code", label: "HS code" },
  { value: "origin_country", label: "Country of origin" },
];
const TEMPLATE = "sku,name,barcode,quantity,bin,low_stock_at,weight_lb,length_in,width_in,height_in,unit_value,hs_code,origin_country\n";
const select =
  "h-10 w-full rounded-[10px] border border-line bg-white px-3 text-[13px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100";

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function Chip({ tone, children }: { tone: "ok" | "neutral" | "warn" | "brand"; children: ReactNode }) {
  return (
    <span
      className={clsx(
        "num rounded-full px-2 py-0.5 text-[12px] font-medium",
        tone === "ok"
          ? "bg-ok-bg text-ok"
          : tone === "warn"
            ? "bg-warn-bg text-warn"
            : tone === "brand"
              ? "bg-brand-50 text-brand"
              : "bg-panel-2 text-ink-2",
      )}
    >
      {children}
    </span>
  );
}

function Notes({ items }: { items: { row: number; reason: string }[] }) {
  return (
    <ul className="max-h-40 overflow-y-auto rounded-2xl bg-panel px-4 py-3 text-[12px]">
      {items.map((s) => (
        <li key={s.row} className="py-1">
          <span className="num font-medium">Row {s.row}</span> · {s.reason}
        </li>
      ))}
    </ul>
  );
}

const DESCRIPTION =
  "Upload a CSV or Excel file of products, with opening stock if you like. Each column is matched to a field; products you already have are updated, never duplicated.";
const note = (setStock: boolean) => (
  <span className="flex items-center gap-1.5">
    <ShieldCheck size={14} /> Matched by customer and SKU.{" "}
    {setStock ? "Products with stock get the file's quantity, as adjustments." : "Stock is only added to products with none yet."}
  </span>
);

function Changes({ items }: { items: ProductImportResultT["stock_set"] }) {
  return (
    <ul className="max-h-40 overflow-y-auto rounded-2xl bg-panel px-4 py-3 text-[12px]">
      {items.map((c) => (
        <li key={c.row} className="py-1">
          <span className="num font-medium">Row {c.row}</span> · {c.sku} in {c.bin_code}:{" "}
          <span className="num">
            {c.before} → {c.after}
          </span>{" "}
          <span className={clsx("num", c.after > c.before ? "text-ok" : "text-bad")}>
            ({c.after > c.before ? "+" : ""}
            {c.after - c.before})
          </span>
        </li>
      ))}
    </ul>
  );
}

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toLocaleString("en-US")}`;

function ImportFlow({
  customers,
  warehouses,
  defaultCustomer,
  onClose,
}: {
  customers: Option[];
  warehouses: WarehouseT[];
  defaultCustomer?: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [settings, setSettings] = useState<ProductImportSettings>({
    customer_id: defaultCustomer || customers[0]?.id || null,
    warehouse_id: warehouses[0]?.id ?? null,
    bin_id: null,
    create_bins: false,
    set_stock: false,
  });
  const bins = useBins(settings.warehouse_id ?? "");
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [preview, setPreview] = useState<ProductImportPreviewT | null>(null);
  const [mapping, setMapping] = useState<Record<string, ProductImportTarget>>({});
  const [result, setResult] = useState<ProductImportResultT | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const undoing = useUndoImport(onClose);

  const shell = (body: ReactNode, footer: ReactNode) => (
    <SheetDialog
      title="Import products"
      description={DESCRIPTION}
      width={680}
      onClose={onClose}
      footerNote={note(settings.set_stock)}
      footer={footer}
    >
      {body}
    </SheetDialog>
  );

  const recount = (nextSettings: ProductImportSettings, nextMapping?: Record<string, ProductImportTarget>) => {
    if (!file || !preview) return;
    start(async () => {
      const r = await previewProductImportAction(file.name, file.data, nextSettings, nextMapping ?? mapping);
      if (!r.ok) return setError(r.error);
      setError(null);
      setPreview({ ...r.data, columns: preview.columns }); // keep the suggestions shown
    });
  };

  const change = (patch: Partial<ProductImportSettings>) => {
    const next = { ...settings, ...patch };
    if ("warehouse_id" in patch) {
      next.bin_id = null;
      if (!patch.warehouse_id) {
        next.create_bins = false;
        next.set_stock = false;
      }
    }
    setSettings(next);
    recount(next);
  };

  const pick = (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_BYTES) return setError("Files can be up to 2 MB.");
    setError(null);
    start(async () => {
      const data = await toBase64(f);
      const r = await previewProductImportAction(f.name, data, settings);
      if (!r.ok) return setError(r.error);
      setFile({ name: f.name, data });
      setPreview(r.data);
      setMapping(Object.fromEntries(r.data.columns.map((c) => [c.column, c.target])));
    });
  };

  const remap = (column: string, target: ProductImportTarget) => {
    const next = { ...mapping, [column]: target };
    setMapping(next);
    recount(settings, next);
  };

  const used = Object.values(mapping).filter((t) => t !== "skip");
  const duplicate = used.find((t, i) => used.indexOf(t) !== i);
  const hasSku = used.includes("sku");
  const hasCustomerColumn = used.includes("customer");
  const hasQuantity = used.includes("quantity");
  const importable = preview ? preview.new + preview.updated : 0;

  const run = () => {
    if (!file) return;
    if (!hasSku) return setError("Map one column to SKU.");
    if (duplicate) return setError(`Two columns are mapped to ${TARGETS.find((t) => t.value === duplicate)?.label}.`);
    setError(null);
    start(async () => {
      const r = await importProductsAction(file.name, file.data, settings, mapping);
      if (!r.ok) return setError(r.error);
      setResult(r.data);
      toast(
        `Imported ${r.data.created + r.data.updated} products`,
        `${r.data.created} new, ${r.data.updated} updated${r.data.units ? `, ${r.data.units.toLocaleString("en-US")} units of opening stock` : ""}${
          r.data.stock_set.length ? `, ${r.data.stock_set.length} stock level${r.data.stock_set.length === 1 ? "" : "s"} set` : ""
        }`,
      );
      router.refresh();
    });
  };

  const settingsBlock = (
    <div className="space-y-2">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block">
          <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">Customer</span>
          <select
            aria-label="Customer"
            value={settings.customer_id ?? ""}
            onChange={(e) => change({ customer_id: e.target.value || null })}
            className={select}
            disabled={pending}
          >
            <option value="">{hasCustomerColumn ? "From the customer column" : "Pick a customer"}</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">Opening stock goes to</span>
          <select
            aria-label="Warehouse"
            value={settings.warehouse_id ?? ""}
            onChange={(e) => change({ warehouse_id: e.target.value || null })}
            className={select}
            disabled={pending}
          >
            <option value="">No stock, products only</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} · {w.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">Bin</span>
          <select
            aria-label="Bin"
            value={settings.bin_id ?? ""}
            onChange={(e) => change({ bin_id: e.target.value || null })}
            className={select}
            disabled={pending || !settings.warehouse_id}
          >
            <option value="">From the bin column</option>
            {bins.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code}
              </option>
            ))}
          </select>
        </label>
      </div>
      {settings.warehouse_id && (
        <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
          <input
            type="checkbox"
            checked={settings.create_bins}
            onChange={(e) => change({ create_bins: e.target.checked })}
            disabled={pending}
            className="h-4 w-4 accent-[var(--color-brand)]"
          />
          Create bins the file names that this warehouse doesn&apos;t have yet
        </label>
      )}
      {settings.warehouse_id && (
        <label className="flex items-start gap-2 text-[12.5px] text-ink-2">
          <input
            type="checkbox"
            checked={settings.set_stock}
            onChange={(e) => change({ set_stock: e.target.checked })}
            disabled={pending}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-brand)]"
          />
          <span>
            Set stock to the file&apos;s quantity for products that already have stock
            <span className="block text-[12px] text-muted">
              Each difference is recorded as an adjustment. Without a bin column or bin, a product in one bin uses that bin.
            </span>
          </span>
        </label>
      )}
    </div>
  );

  if (result) {
    return shell(
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Chip tone="ok">{result.created} created</Chip>
          <Chip tone="neutral">{result.updated} updated</Chip>
          {result.units > 0 && (
            <Chip tone="brand">
              {result.units.toLocaleString("en-US")} units into {result.stocked} product{result.stocked === 1 ? "" : "s"}
            </Chip>
          )}
          {result.bins_created.length > 0 && (
            <Chip tone="neutral">
              {result.bins_created.length} bin{result.bins_created.length === 1 ? "" : "s"} created
            </Chip>
          )}
          {result.stock_set.length > 0 && (
            <Chip tone="brand">
              {result.stock_set.length} stock level{result.stock_set.length === 1 ? "" : "s"} set
            </Chip>
          )}
          {result.skipped.length > 0 && <Chip tone="warn">{result.skipped.length} skipped</Chip>}
        </div>
        {result.skipped.length > 0 && <Notes items={result.skipped} />}
        {result.stock_set.length > 0 && (
          <>
            <p className="text-[12.5px] text-muted">Stock set from the file (recorded as adjustments):</p>
            <Changes items={result.stock_set} />
          </>
        )}
        {result.stock_ignored.length > 0 && (
          <>
            <p className="text-[12.5px] text-muted">These products already had stock, so their quantity was left out:</p>
            <Notes items={result.stock_ignored} />
          </>
        )}
      </div>,
      <span className="flex gap-2">
        <Button disabled={undoing.pending} onClick={() => undoing.undo(result.import_id, file?.name ?? "this file")}>
          <Undo2 size={15} /> Undo this import
        </Button>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </span>,
    );
  }

  if (!preview) {
    return shell(
      <div className="space-y-4">
        {error && <Notice tone="bad">{error}</Notice>}
        {settingsBlock}
        <label
          className={clsx(
            "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-line-strong bg-panel px-6 py-10 text-center hover:bg-panel-2",
            pending && "pointer-events-none opacity-60",
          )}
        >
          <FileUp size={24} className="text-muted" />
          <span className="text-[13px] font-medium">{pending ? "Reading…" : "Choose a CSV or Excel file"}</span>
          <span className="text-[12px] text-muted">Up to 2 MB and 5,000 rows. One product per row; SKU is the only column you must have.</span>
          <input type="file" accept={ACCEPT} className="sr-only" onChange={(e) => pick(e.target.files?.[0])} />
        </label>
        <a
          href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`}
          download="lanewise-products-template.csv"
          className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-brand hover:underline"
        >
          <Download size={14} /> Download a template
        </a>
        <RecentImports />
      </div>,
      <Button onClick={onClose}>Cancel</Button>,
    );
  }

  return shell(
    <div className="space-y-4">
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="flex items-center gap-3 rounded-2xl bg-panel p-3">
        <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-white text-ok">
          <FileSpreadsheet size={18} />
        </span>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-[13px] font-medium">{file?.name}</p>
          <p className="num mt-0.5 text-[12px] text-muted">
            {preview.rows} rows · {preview.columns.length} columns
          </p>
        </div>
        <Button
          size="sm"
          onClick={() => {
            setPreview(null);
            setFile(null);
          }}
        >
          Replace
        </Button>
      </div>
      {settingsBlock}
      <div className="flex flex-wrap gap-2">
        <Chip tone="ok">{preview.new} new</Chip>
        <Chip tone="neutral">{preview.updated} already in Lanewise</Chip>
        {hasQuantity && preview.units > 0 && (
          <Chip tone="brand">
            {preview.units.toLocaleString("en-US")} units of opening stock into {preview.stocked} product{preview.stocked === 1 ? "" : "s"}
          </Chip>
        )}
        {preview.stock_set > 0 && (
          <Chip tone="brand">
            {preview.stock_set} stock level{preview.stock_set === 1 ? "" : "s"} to set ({signed(preview.stock_change)} units)
          </Chip>
        )}
        {preview.stock_ignored > 0 && <Chip tone="neutral">{preview.stock_ignored} already stocked: quantity left out</Chip>}
        {preview.new_bins.length > 0 && (
          <Chip tone="brand">
            {preview.new_bins.length} new bin{preview.new_bins.length === 1 ? "" : "s"}: {preview.new_bins.slice(0, 4).join(", ")}
            {preview.new_bins.length > 4 ? "…" : ""}
          </Chip>
        )}
        {preview.needs_fix > 0 && <Chip tone="warn">{preview.needs_fix} need a fix</Chip>}
      </div>
      {preview.problems.length > 0 && (
        <ul className="rounded-2xl bg-warn-bg px-4 py-3 text-[12px] text-warn">
          {preview.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="max-h-[300px] overflow-y-auto rounded-2xl border border-line px-3">
        <table className="w-full text-left text-[13px]">
          <thead className="sticky top-0 bg-white">
            <tr className="eyebrow">
              <th className="py-3 font-medium">Your column</th>
              <th className="w-6" />
              <th className="py-3 font-medium">Maps to</th>
              <th className="py-3 text-right font-medium">Match</th>
            </tr>
          </thead>
          <tbody>
            {preview.columns.map((c) => {
              const target = mapping[c.column] ?? "skip";
              const confident = target === c.target && c.match >= 80;
              return (
                <tr key={c.column} className="border-t border-line">
                  <td className="max-w-[200px] py-2.5 pr-2 leading-tight">
                    <p className="truncate">{c.column}</p>
                    {c.samples[0] && (
                      <p className="mt-0.5 truncate text-[12px] text-muted" title={c.samples.join(", ")}>
                        {c.samples[0]}
                      </p>
                    )}
                  </td>
                  <td className="text-faint">
                    <ArrowRight size={13} />
                  </td>
                  <td className="py-2.5">
                    <select
                      aria-label={`Import ${c.column} as`}
                      value={target}
                      onChange={(e) => remap(c.column, e.target.value as ProductImportTarget)}
                      className={clsx(
                        "h-10 w-full rounded-[10px] border px-3 text-[13px] outline-none focus:ring-4 focus:ring-brand-100",
                        target === "skip"
                          ? "border-line bg-white text-muted"
                          : confident
                            ? "border-brand-200 bg-brand-50"
                            : "border-[#f3c98b] bg-warn-bg",
                      )}
                    >
                      {TARGETS.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className={clsx("num py-2.5 pl-3 text-right", c.match >= 90 ? "text-ok" : c.match ? "text-warn" : "text-faint")}>
                    {target === c.target && c.match ? `${c.match}%` : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>,
    <>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" onClick={run} disabled={pending || !hasSku || !!duplicate || importable === 0}>
        <Upload size={16} /> {pending ? "Working…" : `Import ${importable} product${importable === 1 ? "" : "s"}`}
      </Button>
    </>,
  );
}

export function ImportProductsButton({
  customers,
  warehouses,
  defaultCustomer,
}: {
  customers: Option[];
  warehouses: WarehouseT[];
  defaultCustomer?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button className="h-10" onClick={() => setOpen(true)} disabled={!customers.length}>
        <Upload size={16} /> Import
      </Button>
      {open && <ImportFlow customers={customers} warehouses={warehouses} defaultCustomer={defaultCustomer} onClose={() => setOpen(false)} />}
    </>
  );
}
