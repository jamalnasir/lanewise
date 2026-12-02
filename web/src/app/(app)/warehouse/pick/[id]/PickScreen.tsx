"use client";

import clsx from "clsx";
import { ArrowRight, Check, CheckCircle2, Minus, PackageCheck, Plus, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState, useTransition } from "react";

import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button, Pill } from "@/components/ui";
import { Scanner } from "@/components/warehouse/Scanner";
import type { PickListT } from "@/lib/api";

import { cancelPickAction, completePickAction, packPickAction, scanPickAction, setPickedAction } from "../../actions";

const STATUS: Record<PickListT["status"], { label: string; tone: "neutral" | "brand" | "ok" | "warn" | "bad" }> = {
  open: { label: "To pick", tone: "neutral" },
  picking: { label: "Picking", tone: "brand" },
  picked: { label: "Picked, to pack", tone: "warn" },
  packed: { label: "Packed", tone: "ok" },
  cancelled: { label: "Cancelled", tone: "bad" },
};

/** Picking an order on a phone or tablet: scan each item; the list is in walking order. */
export function PickScreen({ initial, canWork }: { initial: PickListT; canWork: boolean }) {
  const router = useRouter();
  const [pl, setPl] = useState(initial);
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const picking = canWork && (pl.status === "open" || pl.status === "picking");
  const done = pl.units_picked >= pl.units;
  const next = pl.lines.find((l) => l.picked < l.quantity);

  const onScan = useCallback(
    async (code: string) => {
      const r = await scanPickAction(pl.id, code);
      if (!r.ok) {
        setLast({ ok: false, text: r.error });
        navigator.vibrate?.([80, 60, 80]);
        return;
      }
      setPl(r.data.pick_list);
      setLast({ ok: true, text: `${r.data.sku} from ${r.data.bin_code}: ${r.data.picked} of ${r.data.quantity}` });
      navigator.vibrate?.(40);
    },
    [pl.id],
  );

  const setPicked = (lineId: string, n: number) =>
    start(async () => {
      const r = await setPickedAction(pl.id, lineId, n);
      if (r.ok) setPl(r.data);
      else toast("Couldn't change it", r.error);
    });

  return (
    <div className="mx-auto max-w-[760px] space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
        <Pill tone={STATUS[pl.status].tone}>{STATUS[pl.status].label}</Pill>
        <span>
          Order {pl.order_number} · {pl.customer_name} · ship to {pl.ship_to || "—"}
        </span>
        <span className="ml-auto font-medium">
          {pl.units_picked} of {pl.units} picked
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-panel-2">
        <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${pl.units ? (pl.units_picked / pl.units) * 100 : 0}%` }} />
      </div>

      {picking && (
        <div className="space-y-3 rounded-3xl bg-panel p-4">
          {next ? (
            <p className="text-[14px]">
              Next: <span className="font-mono text-[18px] font-semibold">{next.bin_code}</span> · {next.quantity - next.picked} ×{" "}
              <span className="font-medium">{next.sku}</span> <span className="text-muted">{next.name}</span>
            </p>
          ) : (
            <p className="flex items-center gap-2 text-[14px] font-medium text-ok">
              <CheckCircle2 size={18} /> Everything is in the tote
            </p>
          )}
          <Scanner onScan={onScan} busy={pending} />
          {last && (
            <p className={clsx("flex items-center gap-2 text-[13px]", last.ok ? "text-ok" : "text-bad")}>
              {last.ok ? <Check size={15} /> : <X size={15} />} {last.text}
            </p>
          )}
        </div>
      )}

      <ul className="divide-y divide-line overflow-hidden rounded-3xl border border-line bg-white">
        {pl.lines.map((l) => {
          const full = l.picked >= l.quantity;
          return (
            <li
              key={l.id}
              className={clsx("flex items-center gap-4 px-4 py-3", full && "bg-ok-bg/40", next?.id === l.id && picking && "bg-brand-50")}
            >
              <span className="w-24 shrink-0 font-mono text-[15px] font-semibold">{l.bin_code}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{l.sku}</span>
                <span className="block truncate text-[12px] text-muted">
                  {l.name}
                  {l.barcode && ` · ${l.barcode}`}
                </span>
              </span>
              {picking ? (
                <span className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="One less"
                    disabled={pending || l.picked === 0}
                    onClick={() => setPicked(l.id, l.picked - 1)}
                    className="rounded-full p-1.5 hover:bg-panel disabled:opacity-30"
                  >
                    <Minus size={15} />
                  </button>
                  <span className="num w-14 text-center text-[15px]">
                    {l.picked}/{l.quantity}
                  </span>
                  <button
                    type="button"
                    aria-label="One more"
                    disabled={pending || full}
                    onClick={() => setPicked(l.id, l.picked + 1)}
                    className="rounded-full p-1.5 hover:bg-panel disabled:opacity-30"
                  >
                    <Plus size={15} />
                  </button>
                </span>
              ) : (
                <span className="num text-[15px]">{l.quantity}</span>
              )}
              {full && <CheckCircle2 size={18} className="shrink-0 text-ok" />}
            </li>
          );
        })}
      </ul>

      {picking && (
        <div className="flex justify-between gap-2">
          <Button
            disabled={pending}
            onClick={() =>
              confirm(`Cancel ${pl.number}? Its stock is released for other orders.`) &&
              start(async () => {
                const r = await cancelPickAction(pl.id);
                if (r.ok) router.push("/warehouse?tab=picks");
                else toast("Couldn't cancel", r.error);
              })
            }
          >
            Cancel pick list
          </Button>
          <Button
            variant="primary"
            disabled={pending || !done}
            onClick={() =>
              start(async () => {
                const r = await completePickAction(pl.id);
                if (r.ok) {
                  setPl(r.data);
                  toast("Picked", "The stock has left its bins. Pack it next.");
                } else toast("Couldn't finish picking", r.error);
              })
            }
          >
            <Check size={16} /> Finish picking
          </Button>
        </div>
      )}

      {pl.status === "picked" && canWork && (
        <PackForm
          pl={pl}
          onPacked={(shipmentId) => router.push(`/shipments/${shipmentId}`)}
          onCancelled={() => router.push("/warehouse?tab=picks")}
        />
      )}

      {pl.status === "packed" && pl.shipment_id && (
        <Notice tone="ok">
          Packed.{" "}
          <Link href={`/shipments/${pl.shipment_id}`} className="inline-flex items-center gap-1 font-medium underline">
            Open the shipment to buy the label <ArrowRight size={14} />
          </Link>
        </Notice>
      )}
    </div>
  );
}

function PackForm({ pl, onPacked, onCancelled }: { pl: PickListT; onPacked: (shipmentId: string) => void; onCancelled: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const goods = Number(pl.suggested_weight_lb);
  return (
    <form
      className="space-y-4 rounded-3xl bg-panel p-5"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const n = (k: string) => (f.get(k) ? Number(f.get(k)) : undefined);
        setError(null);
        start(async () => {
          const r = await packPickAction(pl.id, {
            weight_lb: Number(f.get("weight_lb")),
            length_in: n("length_in"),
            width_in: n("width_in"),
            height_in: n("height_in"),
          });
          if (r.ok && r.data.shipment_id) onPacked(r.data.shipment_id);
          else if (!r.ok) setError(r.error);
        });
      }}
    >
      <p className="flex items-center gap-2 text-[15px] font-medium">
        <PackageCheck size={18} className="text-brand" /> Pack it
      </p>
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="grid grid-cols-4 gap-3">
        <label className="col-span-4 block sm:col-span-1">
          <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">Box weight (lb)</span>
          <input name="weight_lb" type="number" min={1} step={1} required defaultValue={Math.max(1, Math.ceil(goods * 1.1))} className={inputClass} />
        </label>
        {(["length_in", "width_in", "height_in"] as const).map((k, i) => (
          <label key={k} className="col-span-4 block sm:col-span-1">
            <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{["Length", "Width", "Height"][i]} (in)</span>
            <input name={k} type="number" min={1} max={200} step="0.1" className={inputClass} />
          </label>
        ))}
      </div>
      <p className="text-[12px] text-muted">
        The products weigh {goods} lb; the suggestion adds 10% for packaging. Packing makes the order&apos;s shipment, then you buy the label as
        usual.
      </p>
      <div className="flex justify-between gap-2">
        <Button
          type="button"
          disabled={pending}
          onClick={() =>
            confirm(`Cancel ${pl.number}? The picked items go back to their bins.`) &&
            start(async () => {
              const r = await cancelPickAction(pl.id);
              if (r.ok) onCancelled();
              else setError(r.error);
            })
          }
        >
          Put it back
        </Button>
        <Button type="submit" variant="primary" disabled={pending}>
          <PackageCheck size={16} /> {pending ? "Packing…" : "Pack and make the shipment"}
        </Button>
      </div>
    </form>
  );
}
