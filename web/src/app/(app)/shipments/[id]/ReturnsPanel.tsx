"use client";

import { ArrowRight, Mail, PackageCheck, Undo2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type FormEvent } from "react";

import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Button, Panel, Pill } from "@/components/ui";
import type { ReturnReason, ReturnRequest, ShipmentReturns } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { RETURN_REASONS, RETURN_STATUS } from "@/lib/returns";

import { createReturnAction, emailReturnLabelAction, receiveReturnAction } from "../../returns/actions";

function StartReturnDialog({
  shipmentId,
  items,
  onClose,
}: {
  shipmentId: string;
  items: ShipmentReturns["items"];
  onClose: () => void;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const chosen = items
      .map((it, i) => ({ title: it.title, quantity: Number(f.get(`qty-${i}`) || 0) }))
      .filter((it) => it.quantity > 0);
    if (chosen.length === 0) return setError("Choose at least one item to return");
    setError(null);
    start(async () => {
      const r = await createReturnAction(shipmentId, {
        reason: f.get("reason") as ReturnReason,
        notes: String(f.get("notes") ?? ""),
        items: chosen,
        contact_email: String(f.get("email") ?? "").trim() || null,
      });
      if (r.ok) {
        toast(`${r.data.number} started`, "Buy the label on the return shipment; it's emailed to the buyer.");
        router.push(`/shipments/${r.data.return_shipment_id}`);
      } else setError(r.error);
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-labelledby="return-title">
      <button className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <form onSubmit={submit} className="relative w-full max-w-[500px] space-y-4 rounded-[28px] bg-white p-7 shadow-pop">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="return-title" className="text-[22px] font-medium tracking-[-0.02em]">
              Start a return
            </h2>
            <p className="text-[14px] text-muted">Creates a return shipment back to your pickup address.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-2 hover:bg-panel" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        {error && <Notice tone="bad">{error}</Notice>}
        <label className="block">
          <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Reason</span>
          <select name="reason" required defaultValue="damaged" className={inputClass}>
            {RETURN_REASONS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend className="mb-1.5 text-[13.5px] font-medium text-ink-2">Items coming back</legend>
          <ul className="divide-y divide-line rounded-2xl bg-panel">
            {items.map((it, i) => (
              <li key={it.title} className="flex items-center gap-3 px-4 py-2.5">
                <span className="min-w-0 flex-1 truncate text-[14px]">{it.title}</span>
                <input
                  name={`qty-${i}`}
                  type="number"
                  min={0}
                  max={it.quantity}
                  defaultValue={it.quantity}
                  aria-label={`Quantity of ${it.title}`}
                  className={`${inputClass} !h-9 !w-20 shrink-0 text-right`}
                />
                <span className="w-12 text-[13px] text-muted">of {it.quantity}</span>
              </li>
            ))}
          </ul>
        </fieldset>
        <label className="block">
          <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Email the label to</span>
          <input name="email" type="email" placeholder="buyer@example.com" className={inputClass} />
          <span className="mt-1 block text-[12.5px] text-muted">Optional. Store orders use the buyer&apos;s email.</span>
        </label>
        <label className="block">
          <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Notes</span>
          <textarea name="notes" rows={2} maxLength={2000} className={`${inputClass} h-auto py-2`} />
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={pending}>
            <Undo2 size={16} /> {pending ? "Starting…" : "Start return"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function ReturnActions({ r }: { r: ReturnRequest }) {
  const [pending, start] = useTransition();
  const run = (fn: () => ReturnType<typeof receiveReturnAction>, done: string) =>
    start(async () => {
      const res = await fn();
      toast(res.ok ? done : "Couldn't do that", res.ok ? undefined : res.error);
    });
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {r.status === "label_created" && r.contact_email && (
        <Button size="sm" disabled={pending} onClick={() => run(() => emailReturnLabelAction(r.id), `Label emailed to ${r.contact_email}`)}>
          <Mail size={14} /> Email label again
        </Button>
      )}
      {(r.status === "approved" || r.status === "label_created") && (
        <Button size="sm" disabled={pending} onClick={() => run(() => receiveReturnAction(r.id), `${r.number} received`)}>
          <PackageCheck size={14} /> Mark received
        </Button>
      )}
    </div>
  );
}

export function ReturnsPanel({
  shipmentId,
  data,
  canManage,
}: {
  shipmentId: string;
  data: ShipmentReturns;
  canManage: boolean;
}) {
  const tz = useTimeZone();
  const [starting, setStarting] = useState(false);
  const r = data.return_of;

  if (r) {
    const st = RETURN_STATUS[r.status]!;
    return (
      <Panel className="p-6">
        <p className="flex items-center gap-2 text-[15px] font-medium">
          <Undo2 size={16} /> Return {r.number}
          <Pill tone={st.tone}>{st.label}</Pill>
        </p>
        <p className="mt-2 text-[14px] text-ink-2">
          {r.reason_label} · {r.items.map((i) => `${i.quantity} × ${i.title}`).join(", ")}
        </p>
        {r.notes && <p className="mt-1 text-[13.5px] text-muted">“{r.notes}”</p>}
        <p className="mt-2 text-[13px] text-muted">
          Returning{" "}
          <Link href={`/shipments/${r.shipment_id}`} className="font-medium text-brand hover:underline">
            {r.shipment_number}
          </Link>
          {r.contact_email ? (
            <>
              {" "}
              · label {r.label_emailed_at ? "emailed" : "goes"} to {r.contact_email}
            </>
          ) : (
            " · no buyer email: print the label and send it yourself"
          )}
        </p>
        {canManage && <ReturnActions r={r} />}
      </Panel>
    );
  }

  if (data.returns.length === 0 && !data.can_return) return null;

  return (
    <Panel className="p-6">
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-[15px] font-medium">
          <Undo2 size={16} /> Returns
        </p>
        {canManage && data.can_return && (
          <Button size="sm" onClick={() => setStarting(true)}>
            Start a return
          </Button>
        )}
      </div>
      {data.returns.length === 0 ? (
        <p className="mt-2 text-[14px] text-muted">
          No returns. Buyers can also ask for one on your return page with this tracking number.
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {data.returns.map((ret) => {
            const st = RETURN_STATUS[ret.status]!;
            return (
              <li key={ret.id} className="rounded-2xl bg-white px-4 py-3 shadow-card">
                <p className="flex items-center gap-2 text-[14.5px] font-medium">
                  {ret.number} <Pill tone={st.tone}>{st.label}</Pill>
                </p>
                <p className="mt-0.5 text-[13px] text-muted">
                  {ret.reason_label} · {fmtDate(ret.created_at, tz)}
                  {ret.return_shipment_id && (
                    <>
                      {" · "}
                      <Link href={`/shipments/${ret.return_shipment_id}`} className="inline-flex items-center gap-0.5 font-medium text-brand hover:underline">
                        {ret.return_shipment_number} <ArrowRight size={12} />
                      </Link>
                    </>
                  )}
                  {ret.status === "requested" && (
                    <>
                      {" · "}
                      <Link href="/returns" className="font-medium text-brand hover:underline">
                        Review
                      </Link>
                    </>
                  )}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {starting && <StartReturnDialog shipmentId={shipmentId} items={data.items} onClose={() => setStarting(false)} />}
    </Panel>
  );
}
