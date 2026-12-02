"use client";

import clsx from "clsx";
import { Check, Package, Plus, ShieldCheck, Upload, X } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";

import { toast } from "@/components/shell/Toaster";
import { AgentOrb } from "@/components/ui";

import { logExceptionAction } from "@/app/(app)/exceptions/actions";

export type LoadOption = { id: string; number: string; customer: string; status: string };

const SEVERITIES = ["low", "medium", "high", "critical"] as const;
const TYPES = [
  ["delay", "Delay"],
  ["temperature", "Temperature"],
  ["damage", "Damage"],
  ["shortage", "Shortage"],
  ["breakdown", "Breakdown"],
  ["other", "Other"],
] as const;
const ACTIVE = ["booked", "assigned", "picked_up", "in_transit", "out_for_delivery", "failed"];
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

function Box({ on, onChange, title, note }: { on: boolean; onChange: (v: boolean) => void; title: string; note: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="sr-only" />
      <span className={clsx("mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border", on ? "border-brand bg-brand text-white" : "border-line-strong bg-white")}>
        {on && <Check size={14} strokeWidth={3} />}
      </span>
      <span>
        <span className="block text-[15px]">{title}</span>
        <span className="block text-[13px] text-muted">{note}</span>
      </span>
    </label>
  );
}

/** "Log exception": a person reports what happened on a load. The options underneath do real
 *  things: the shipment's timeline, its risk, a customer email draft (approved before it goes)
 *  and photos saved to the shipment's documents. */
export function LogExceptionButton({ loads }: { loads: LoadOption[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-10 items-center gap-2 rounded-full bg-brand px-4 text-[13px] font-medium text-white hover:bg-brand-600"
      >
        <Plus size={16} /> Log exception
      </button>
      {open && <LogExceptionDialog loads={loads} onClose={() => setOpen(false)} />}
    </>
  );
}

function LogExceptionDialog({ loads, onClose }: { loads: LoadOption[]; onClose: () => void }) {
  const choices = loads.filter((l) => ACTIVE.includes(l.status));
  const [shipmentId, setShipmentId] = useState(choices[0]?.id ?? "");
  const [severity, setSeverity] = useState<(typeof SEVERITIES)[number]>("medium");
  const [type, setType] = useState<(typeof TYPES)[number][0]>("delay");
  const [text, setText] = useState("");
  const [timeline, setTimeline] = useState(true);
  const [risk, setRisk] = useState(false);
  const [draft, setDraft] = useState(false);
  const [photos, setPhotos] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const load = choices.find((l) => l.id === shipmentId);
  const customer = load?.customer || "The customer";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = () => {
    if (!shipmentId) return setError("Choose the shipment");
    if (text.trim().length < 3) return setError("Say what happened");
    if (photos.reduce((n, p) => n + p.size, 0) > 10 * 1024 * 1024) return setError("Photos can be up to 10 MB in total");
    const form = new FormData();
    form.set("payload", JSON.stringify({ shipment_id: shipmentId, type, severity, description: text, add_to_timeline: timeline, mark_at_risk: risk, draft_customer_update: draft }));
    for (const p of photos) form.append("photos", p);
    setError(null);
    start(async () => {
      const r = await logExceptionAction(form);
      if (!r.ok) return setError(r.error);
      toast(`Exception logged on ${load?.number ?? "the shipment"}`, r.done.join(" · ") || undefined);
      onClose();
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-label="Log an exception">
      <button className="absolute inset-0 bg-ink/25 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <div className="relative flex max-h-[calc(100dvh-2rem)] w-[min(720px,calc(100vw-2rem))] flex-col overflow-hidden rounded-[32px] bg-white shadow-pop">
        <div className="min-h-0 flex-1 overflow-y-auto px-9 pt-8 pb-6">
          <div className="flex items-start justify-between gap-6">
            <span className="inline-flex items-center gap-2 rounded-full bg-brand-50 py-1 pr-3.5 pl-1.5 text-[13px] font-medium text-brand">
              <AgentOrb size={20} /> Exception Agent
            </span>
            <button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-1.5 hover:bg-panel">
              <X size={20} />
            </button>
          </div>
          <h2 className="mt-3 text-[32px] leading-[38px] font-light tracking-[-0.02em]">Log an exception</h2>
          <p className="mt-2 max-w-[600px] text-[15px] leading-relaxed text-muted">Tell us what happened. It joins the exceptions list, and you choose what else happens now.</p>

          {error && <p className="mt-4 rounded-2xl bg-bad-bg px-4 py-2.5 text-[13px] text-bad">{error}</p>}

          <div className="mt-6 grid gap-5 sm:grid-cols-[minmax(0,1fr)_auto]">
            <label className="block min-w-0">
              <span className="mb-2 block text-[14px] text-ink-2">Shipment</span>
              <span className="relative block">
                <Package size={17} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-ink-2" />
                <select
                  value={shipmentId}
                  onChange={(e) => setShipmentId(e.target.value)}
                  className="h-12 w-full truncate rounded-2xl border border-line bg-panel pr-4 pl-11 text-[15px] outline-none focus:border-brand focus:bg-white focus:ring-4 focus:ring-brand-100"
                >
                  {choices.length === 0 && <option value="">No active shipments</option>}
                  {choices.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.number} · {l.customer}
                    </option>
                  ))}
                </select>
              </span>
            </label>
            <div>
              <span className="mb-2 block text-[14px] text-ink-2">Severity</span>
              <div className="flex h-12 items-center rounded-full bg-panel p-1" role="radiogroup" aria-label="Severity">
                {SEVERITIES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    role="radio"
                    aria-checked={severity === s}
                    onClick={() => {
                      setSeverity(s);
                      if (s === "high" || s === "critical") setRisk(true);
                    }}
                    className={clsx("h-10 rounded-full px-4 text-[14px]", severity === s ? "bg-white font-medium shadow-card" : "text-ink-2 hover:text-ink")}
                  >
                    {cap(s)}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <p className="mt-5 mb-2 text-[14px] text-ink-2">Type</p>
          <div className="flex flex-wrap gap-2">
            {TYPES.map(([k, label]) => (
              <button
                key={k}
                type="button"
                aria-pressed={type === k}
                onClick={() => setType(k)}
                className={clsx(
                  "flex h-10 items-center gap-1.5 rounded-full border px-4 text-[14px]",
                  type === k ? "border-ink bg-ink font-medium text-white" : "border-line-strong bg-white hover:bg-panel",
                )}
              >
                {type === k && <Check size={15} />} {label}
              </button>
            ))}
          </div>

          <label className="mt-5 block">
            <span className="mb-2 block text-[14px] text-ink-2">What happened</span>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              maxLength={2000}
              placeholder="e.g. Reefer alarm at 41°F near Vacaville; the driver pulled over to check the unit."
              className="w-full resize-none rounded-2xl border border-line px-4 py-3 text-[15px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100"
            />
          </label>

          <div className="mt-5 rounded-3xl bg-brand-50 p-5">
            <p className="mb-4 flex items-center gap-2 text-[13px] font-medium tracking-[0.06em] text-brand uppercase">
              <AgentOrb size={18} /> Also do when I log this
            </p>
            <div className="space-y-4">
              <Box on={timeline} onChange={setTimeline} title="Add it to the shipment's timeline" note="Everyone looking at the load sees what happened" />
              <Box on={risk} onChange={setRisk} title={`Mark ${load?.number ?? "the load"} at high risk`} note="Dispatch and the agents treat it as likely to miss its window" />
              <Box on={draft} onChange={setDraft} title={`Draft an update to ${customer}`} note="The Customer agent writes it; you review the message before it goes" />
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <input
              ref={fileRef}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,image/heic"
              className="hidden"
              onChange={(e) => setPhotos(Array.from(e.target.files ?? []).slice(0, 5))}
            />
            <button type="button" onClick={() => fileRef.current?.click()} className="flex h-11 items-center gap-2 rounded-full border border-line-strong px-4 text-[14px] font-medium hover:bg-panel">
              <Upload size={16} /> Add photos
            </button>
            <span className="text-[13px] text-muted">
              {photos.length ? `${photos.length} photo${photos.length === 1 ? "" : "s"}: ${photos.map((p) => p.name).join(", ")}` : "Up to 5 photos, saved to the shipment's documents"}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-t border-line px-9 py-5">
          <p className="flex items-center gap-2 text-[14px] text-muted">
            <ShieldCheck size={16} /> {customer} hears nothing until you choose
          </p>
          <div className="flex items-center gap-3">
            <button type="button" onClick={onClose} className="h-12 rounded-full border border-line-strong px-6 text-[15px] font-medium hover:bg-panel">
              Cancel
            </button>
            <button
              type="button"
              disabled={pending || !shipmentId}
              onClick={submit}
              className="h-12 rounded-full bg-brand px-7 text-[15px] font-medium text-white hover:bg-brand-600 disabled:opacity-50"
            >
              {pending ? "Logging…" : "Log exception"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
