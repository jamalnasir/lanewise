"use client";

import clsx from "clsx";
import { Check, CheckCircle2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useState, useTransition } from "react";

import { Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button, Pill } from "@/components/ui";
import { Scanner } from "@/components/warehouse/Scanner";
import type { CountT } from "@/lib/api";

import { cancelCountAction, completeCountAction, recordCountAction } from "../../actions";

/** Counting bins: pick a bin, scan or type what's there. Blind: expected numbers come after. */
export function CountScreen({ initial, canWork }: { initial: CountT; canWork: boolean }) {
  const router = useRouter();
  const [c, setC] = useState(initial);
  const [binId, setBinId] = useState(initial.bins[0]?.id ?? "");
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const [result, setResult] = useState<{ differences: number; units_off: number } | null>(null);
  const [pending, start] = useTransition();
  const open = c.status === "open" && canWork;
  const lines = c.lines.filter((l) => l.bin_id === binId);
  const bin = c.bins.find((b) => b.id === binId);

  const save = useCallback(
    async (body: { product_id?: string; code?: string; counted: number }) => {
      const r = await recordCountAction(c.id, { bin_id: binId, ...body });
      if (r.ok) setC(r.data);
      return r;
    },
    [c.id, binId],
  );

  const onScan = useCallback(
    async (code: string) => {
      const line = c.lines.find((l) => l.bin_id === binId && (l.barcode === code || l.sku === code));
      // One more of what's already on the sheet, or a product nobody expected in this bin.
      const r = line ? await save({ product_id: line.product_id, counted: (line.counted ?? 0) + 1 }) : await save({ code, counted: 1 });
      if (!r.ok) {
        setLast({ ok: false, text: r.error });
        navigator.vibrate?.([80, 60, 80]);
        return;
      }
      const now = r.data.lines.find((l) => l.bin_id === binId && (l.barcode === code || l.sku === code));
      setLast({ ok: true, text: `${now?.sku ?? code}: ${now?.counted ?? 1} in ${bin?.code}` });
      navigator.vibrate?.(40);
    },
    [c.lines, binId, bin?.code, save],
  );

  if (c.status === "completed") {
    return (
      <div className="mx-auto max-w-[820px] space-y-4">
        <Notice tone="ok">
          Completed by {c.completed_by_name || "—"}
          {result &&
            ` · ${result.differences} difference${result.differences === 1 ? "" : "s"}, ${result.units_off} unit${result.units_off === 1 ? "" : "s"} off`}
          . Differences were posted to the stock ledger.
        </Notice>
        <table className="w-full overflow-hidden rounded-3xl border border-line bg-white text-[13px]">
          <thead>
            <tr className="eyebrow border-b border-line text-left">
              <th className="px-4 py-3 font-medium">Bin</th>
              <th className="font-medium">Product</th>
              <th className="text-right font-medium">Expected</th>
              <th className="text-right font-medium">Counted</th>
              <th className="pr-4 text-right font-medium">Difference</th>
            </tr>
          </thead>
          <tbody>
            {c.lines.map((l) => (
              <tr key={l.id} className="border-b border-line last:border-0">
                <td className="px-4 py-2.5 font-mono">{l.bin_code}</td>
                <td>
                  <span className="font-medium">{l.sku}</span> <span className="text-muted">{l.name}</span>
                </td>
                <td className="num text-right">{l.expected}</td>
                <td className="num text-right">{l.counted}</td>
                <td className={clsx("num pr-4 text-right font-medium", l.difference ? "text-bad" : "text-ok")}>
                  {l.difference ? (l.difference > 0 ? `+${l.difference}` : l.difference) : "✓"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const counted = (id: string) => c.lines.filter((l) => l.bin_id === id).every((l) => l.counted !== null);
  return (
    <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
      <aside className="space-y-1 rounded-3xl bg-panel p-2">
        <p className="eyebrow px-3 pt-2 pb-1">
          {c.bins.length} bin{c.bins.length === 1 ? "" : "s"} · {c.lines_counted}/{c.lines.length} lines counted
        </p>
        {c.bins.map((b) => (
          <button
            key={b.id}
            type="button"
            onClick={() => setBinId(b.id)}
            className={clsx(
              "flex w-full items-center justify-between rounded-xl px-3 py-2 text-left font-mono text-[13px]",
              b.id === binId ? "bg-white shadow-sm" : "hover:bg-white/60",
            )}
          >
            {b.code}
            {counted(b.id) && <CheckCircle2 size={14} className="text-ok" />}
          </button>
        ))}
      </aside>

      <section className="space-y-4">
        <div className="flex items-center gap-3">
          <p className="font-mono text-[22px] font-semibold">{bin?.code}</p>
          {bin?.zone && <Pill tone="neutral">{bin.zone}</Pill>}
          <span className="text-[12.5px] text-muted">Count everything in this bin. Expected numbers appear when the count is completed.</span>
        </div>
        {open && (
          <>
            <Scanner onScan={onScan} busy={pending} placeholder="Scan each item in this bin" />
            {last && (
              <p className={clsx("flex items-center gap-2 text-[13px]", last.ok ? "text-ok" : "text-bad")}>
                {last.ok ? <Check size={15} /> : <X size={15} />} {last.text}
              </p>
            )}
          </>
        )}
        <ul className="divide-y divide-line overflow-hidden rounded-3xl border border-line bg-white">
          {lines.map((l) => (
            <li key={l.id} className="flex items-center gap-4 px-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{l.sku}</span>
                <span className="block truncate text-[12px] text-muted">{l.name}</span>
              </span>
              <input
                type="number"
                min={0}
                aria-label={`Counted ${l.sku}`}
                disabled={!open}
                defaultValue={l.counted ?? ""}
                key={`${l.id}-${l.counted}`}
                placeholder="—"
                onBlur={(e) => {
                  const v = e.target.value;
                  if (v === "" || Number(v) === l.counted) return;
                  start(async () => {
                    const r = await save({ product_id: l.product_id, counted: Number(v) });
                    if (!r.ok) toast("Couldn't save", r.error);
                  });
                }}
                className="num h-10 w-24 rounded-xl border border-line-strong px-3 text-right text-[15px] outline-none focus:border-brand"
              />
            </li>
          ))}
          {lines.length === 0 && <li className="px-4 py-6 text-center text-[13px] text-muted">Nothing expected here. Scan anything you find.</li>}
        </ul>
        {open && lines.some((l) => l.counted === null) && (
          <button
            type="button"
            className="text-[12.5px] font-medium text-brand hover:underline"
            onClick={() =>
              start(async () => {
                for (const l of lines.filter((x) => x.counted === null)) await save({ product_id: l.product_id, counted: 0 });
              })
            }
          >
            The rest of this bin is empty: count 0 for the others
          </button>
        )}

        {open && (
          <div className="flex justify-between gap-2 border-t border-line pt-4">
            <Button
              disabled={pending}
              onClick={() =>
                confirm(`Cancel ${c.number}? Nothing is changed.`) &&
                start(async () => {
                  const r = await cancelCountAction(c.id);
                  if (r.ok) router.push("/warehouse?tab=counts");
                })
              }
            >
              Cancel count
            </Button>
            <Button
              variant="primary"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await completeCountAction(c.id);
                  if (r.ok) {
                    setC(r.data.count);
                    setResult({ differences: r.data.differences, units_off: r.data.units_off });
                  } else toast("Can't complete yet", r.error);
                })
              }
            >
              <Check size={16} /> Complete count
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}
