"use client";

import clsx from "clsx";
import { FileText, Lock, Plus, Save, Trash2, TriangleAlert } from "lucide-react";
import { useState, useTransition } from "react";

import { inputClass } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button, Panel, Pill } from "@/components/ui";
import type { CustomsIn, ShipmentCustoms } from "@/lib/api";

import { saveCustomsAction } from "./actions";

type Item = {
  description: string;
  quantity: string;
  unit_value: string;
  weight_lb: string;
  origin_country: string;
  hs_code: string;
  sku: string;
};

const CONTENTS: { value: CustomsIn["contents_type"]; label: string }[] = [
  { value: "merchandise", label: "Merchandise (sold)" },
  { value: "gift", label: "Gift" },
  { value: "sample", label: "Commercial sample" },
  { value: "documents", label: "Documents" },
  { value: "returned_goods", label: "Returned goods" },
  { value: "repair", label: "Repair or warranty" },
];
const CURRENCIES = ["USD", "CAD", "EUR", "GBP", "MXN", "AUD", "JPY", "AED"];

const blank = (): Item => ({
  description: "",
  quantity: "1",
  unit_value: "",
  weight_lb: "",
  origin_country: "US",
  hs_code: "",
  sku: "",
});

const money = (n: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency }).format(n);

export function CustomsPanel({
  shipmentId,
  shipmentNumber,
  shipmentWeightLb,
  destinationCountry,
  data,
  canEdit,
}: {
  shipmentId: string;
  shipmentNumber: string;
  shipmentWeightLb: number;
  destinationCountry: string;
  data: ShipmentCustoms;
  canEdit: boolean;
}) {
  const d = data.declaration;
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [contents, setContents] = useState<CustomsIn["contents_type"]>(d?.contents_type ?? "merchandise");
  const [incoterm, setIncoterm] = useState<CustomsIn["incoterm"]>(d?.incoterm ?? "DAP");
  const [currency, setCurrency] = useState(d?.currency ?? "USD");
  const [invoiceNumber, setInvoiceNumber] = useState(d?.invoice_number ?? "");
  const [exporterTax, setExporterTax] = useState(d?.exporter_tax_id ?? "");
  const [importerTax, setImporterTax] = useState(d?.importer_tax_id ?? "");
  const [items, setItems] = useState<Item[]>(
    d?.items.map((i) => ({
      description: i.description,
      quantity: String(i.quantity),
      unit_value: String(Number(i.unit_value)),
      weight_lb: String(Number(i.weight_lb)),
      origin_country: i.origin_country,
      hs_code: i.hs_code,
      sku: i.sku,
    })) ?? [blank()],
  );
  const locked = data.locked || !canEdit;

  const totalValue = items.reduce((t, i) => t + (Number(i.quantity) || 0) * (Number(i.unit_value) || 0), 0);
  const totalWeight = items.reduce((t, i) => t + (Number(i.quantity) || 0) * (Number(i.weight_lb) || 0), 0);
  const heavier = totalWeight > shipmentWeightLb && shipmentWeightLb > 0;

  const update = (n: number, patch: Partial<Item>) => setItems((all) => all.map((it, i) => (i === n ? { ...it, ...patch } : it)));

  const save = () => {
    setError(null);
    start(async () => {
      const r = await saveCustomsAction(shipmentId, {
        contents_type: contents,
        incoterm,
        currency,
        invoice_number: invoiceNumber.trim(),
        exporter_tax_id: exporterTax.trim(),
        importer_tax_id: importerTax.trim(),
        items: items.map((i) => ({
          description: i.description.trim(),
          quantity: Number(i.quantity) || 0,
          unit_value: i.unit_value.trim() || "0",
          weight_lb: i.weight_lb.trim() || "0",
          origin_country: i.origin_country.trim(),
          hs_code: i.hs_code.trim(),
          sku: i.sku.trim(),
        })),
      });
      if (r.ok) toast("Customs declaration saved", "Carriers receive it with the label.");
      else setError(r.error);
    });
  };

  const cell = "h-10 w-full rounded-lg border border-line bg-white px-2.5 text-[13px] outline-none focus:border-brand disabled:bg-panel";

  return (
    <Panel className="scroll-mt-24 p-6" id="customs">
      <div className="mb-4 flex items-start gap-3">
        <div className="flex-1">
          <p className="flex items-center gap-2 text-[16px] font-medium">
            Customs declaration
            {d ? <Pill tone="ok">Declared</Pill> : <Pill tone="warn">Needed</Pill>}
          </p>
          <p className="text-[12.5px] text-muted">
            Crossing into {destinationCountry}: carriers file this with customs and print it on the commercial invoice.
          </p>
        </div>
        {d && (
          <a
            href={`/api/invoices/${shipmentId}`}
            target="_blank"
            rel="noopener"
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-line-strong bg-white px-3.5 text-[12px] font-medium hover:bg-panel"
          >
            <FileText size={14} /> {data.locked ? "Commercial invoice" : "Draft invoice"}
          </a>
        )}
      </div>

      {data.locked && (
        <p className="mb-4 flex items-center gap-2 rounded-xl bg-panel px-3.5 py-2.5 text-[12.5px] text-ink-2">
          <Lock size={15} className="shrink-0 text-muted" /> Filed with the label. Void the label to change it.
        </p>
      )}
      {error && (
        <p className="mb-4 flex gap-2 rounded-xl bg-bad-bg px-3.5 py-2.5 text-[12.5px] text-bad">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}

      <fieldset disabled={locked || pending} className="space-y-4">
        <div className="grid grid-cols-3 gap-4">
          <label className="block">
            <span className="mb-1.5 block text-[12px] text-muted">Contents</span>
            <select className={inputClass} value={contents} onChange={(e) => setContents(e.target.value as CustomsIn["contents_type"])}>
              {CONTENTS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <div>
            <span className="mb-1.5 block text-[12px] text-muted">Duties and taxes</span>
            <div role="radiogroup" aria-label="Who pays duties and taxes" className="grid h-12 grid-cols-2 gap-1 rounded-xl bg-panel p-1">
              {(
                [
                  ["DAP", "Receiver pays"],
                  ["DDP", "We pay"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={incoterm === value}
                  title={value === "DAP" ? "DAP: delivered at place" : "DDP: delivered duty paid"}
                  onClick={() => setIncoterm(value)}
                  className={clsx(
                    "rounded-lg text-[12.5px]",
                    incoterm === value ? "bg-white font-medium shadow-card" : "text-ink-2 hover:bg-white/60",
                  )}
                >
                  {label} <span className="text-muted">· {value}</span>
                </button>
              ))}
            </div>
          </div>
          <label className="block">
            <span className="mb-1.5 block text-[12px] text-muted">Currency</span>
            <select className={inputClass} value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {CURRENCIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[12px] text-muted">Invoice number</span>
            <input className={inputClass} value={invoiceNumber} maxLength={35} placeholder={shipmentNumber} onChange={(e) => setInvoiceNumber(e.target.value)} />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[12px] text-muted">Your tax ID (EIN / EORI, optional)</span>
            <input className={inputClass} value={exporterTax} maxLength={40} onChange={(e) => setExporterTax(e.target.value)} />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[12px] text-muted">Receiver&apos;s tax / VAT ID (optional)</span>
            <input className={inputClass} value={importerTax} maxLength={40} onChange={(e) => setImporterTax(e.target.value)} />
          </label>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-separate border-spacing-y-1.5 text-left">
            <thead className="text-[11.5px] text-muted">
              <tr>
                <th className="w-[30%] font-normal">Description</th>
                <th className="w-[8%] font-normal">Qty</th>
                <th className="w-[12%] font-normal">Unit value</th>
                <th className="w-[11%] font-normal">Unit weight lb</th>
                <th className="w-[9%] font-normal">Made in</th>
                <th className="w-[13%] font-normal">HS code</th>
                <th className="w-[12%] font-normal">SKU</th>
                <th className="w-[5%]" />
              </tr>
            </thead>
            <tbody>
              {items.map((it, n) => (
                <tr key={n}>
                  <td className="pr-1.5">
                    <input
                      aria-label={`Item ${n + 1} description`}
                      className={cell}
                      value={it.description}
                      maxLength={105}
                      placeholder="e.g. Men's cotton t-shirts"
                      onChange={(e) => update(n, { description: e.target.value })}
                    />
                  </td>
                  <td className="pr-1.5">
                    <input aria-label={`Item ${n + 1} quantity`} className={clsx(cell, "num")} inputMode="numeric" value={it.quantity} onChange={(e) => update(n, { quantity: e.target.value.replace(/\D/g, "") })} />
                  </td>
                  <td className="pr-1.5">
                    <input aria-label={`Item ${n + 1} unit value`} className={clsx(cell, "num")} inputMode="decimal" value={it.unit_value} placeholder="0.00" onChange={(e) => update(n, { unit_value: e.target.value })} />
                  </td>
                  <td className="pr-1.5">
                    <input aria-label={`Item ${n + 1} unit weight`} className={clsx(cell, "num")} inputMode="decimal" value={it.weight_lb} placeholder="0.0" onChange={(e) => update(n, { weight_lb: e.target.value })} />
                  </td>
                  <td className="pr-1.5">
                    <input
                      aria-label={`Item ${n + 1} country of origin`}
                      className={clsx(cell, "uppercase")}
                      maxLength={2}
                      value={it.origin_country}
                      onChange={(e) => update(n, { origin_country: e.target.value.toUpperCase() })}
                    />
                  </td>
                  <td className="pr-1.5">
                    <input aria-label={`Item ${n + 1} HS code`} className={clsx(cell, "num")} maxLength={14} value={it.hs_code} placeholder="6109.10" onChange={(e) => update(n, { hs_code: e.target.value })} />
                  </td>
                  <td className="pr-1.5">
                    <input aria-label={`Item ${n + 1} SKU`} className={cell} maxLength={35} value={it.sku} onChange={(e) => update(n, { sku: e.target.value })} />
                  </td>
                  <td>
                    <button
                      type="button"
                      aria-label={`Remove item ${n + 1}`}
                      disabled={items.length === 1}
                      onClick={() => setItems((all) => all.filter((_, i) => i !== n))}
                      className="rounded-full p-2 text-muted hover:bg-bad-bg hover:text-bad disabled:opacity-30 disabled:hover:bg-transparent"
                    >
                      <Trash2 size={15} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {!locked && (
            <Button type="button" size="sm" onClick={() => setItems((all) => [...all, blank()])} disabled={items.length >= 100}>
              <Plus size={14} /> Add item
            </Button>
          )}
          <p className="num ml-auto text-[12.5px] text-ink-2">
            {items.length} line{items.length === 1 ? "" : "s"} · {totalWeight.toFixed(1)} lb ·{" "}
            <span className="font-semibold text-ink">{money(totalValue, currency)}</span>
          </p>
        </div>
        {heavier && (
          <p className="flex items-center gap-2 text-[12px] text-warn">
            <TriangleAlert size={15} /> Items weigh more than the shipment ({shipmentWeightLb} lb). Check the weights.
          </p>
        )}
        <p className="text-[12px] text-muted">
          Describe each item specifically (material and use), as customs officers read it. HS codes speed up clearance and
          are required by many countries.
        </p>
        {!locked && (
          <div className="flex justify-end">
            <Button type="button" variant="primary" onClick={save} disabled={pending}>
              <Save size={16} /> {pending ? "Saving…" : d ? "Save changes" : "Save declaration"}
            </Button>
          </div>
        )}
      </fieldset>
    </Panel>
  );
}
