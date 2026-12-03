"use client";

import { RotateCcw } from "lucide-react";
import { useState, useTransition } from "react";

import { useTimeZone } from "@/components/TimeZone";
import { Pill } from "@/components/ui";
import { fmtDateWith } from "@/lib/format";
import type { PortalShipmentDetail } from "@/lib/portal";
import { RETURN_REASONS, RETURN_STATUS } from "@/lib/returns";

import { portalReturnAction } from "../../../actions";

const field = "w-full rounded-xl border border-line bg-white px-3 text-[13px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100";

/** Returns of this shipment, and a form to ask for one while it can still come back. */
export function ReturnCard({ slug, s }: { slug: string; s: PortalShipmentDetail }) {
  const tz = useTimeZone();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<string>("damaged");
  const [notes, setNotes] = useState("");
  const [qty, setQty] = useState<Record<string, number>>(() => Object.fromEntries(s.returnable_items.map((i) => [i.title, i.quantity])));
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (!s.returns.length && !s.can_request_return) return null;
  const reasonLabel = (r: string) => RETURN_REASONS.find((x) => x.value === r)?.label ?? r;
  const day = (iso: string) => fmtDateWith(iso, tz, { month: "short", day: "numeric" });

  return (
    <section className="rounded-3xl bg-white p-6 shadow-card">
      <h2 className="flex items-center gap-2 text-[15px] font-medium">
        <RotateCcw size={16} className="text-muted" /> Returns
      </h2>
      {s.returns.length > 0 && (
        <ul className="mt-3 space-y-2">
          {s.returns.map((r) => (
            <li key={r.number} className="rounded-xl bg-panel px-3 py-2.5 text-[12.5px]">
              <p className="flex items-center justify-between gap-2">
                <span className="font-medium">{r.number}</span>
                <Pill tone={RETURN_STATUS[r.status]?.tone ?? "neutral"}>{RETURN_STATUS[r.status]?.label ?? r.status}</Pill>
              </p>
              <p className="mt-1 text-ink-2">
                {reasonLabel(r.reason)} · asked {day(r.created_at)}
              </p>
              {r.decision_note && <p className="mt-1 text-muted">“{r.decision_note}”</p>}
            </li>
          ))}
        </ul>
      )}
      {done && (
        <p className="mt-3 rounded-xl bg-ok-bg px-3 py-2.5 text-[12.5px] text-ok">
          Return {done} requested. You&apos;ll get an email with a return label once it&apos;s approved.
        </p>
      )}
      {s.can_request_return && !done && !open && (
        <>
          <p className="mt-2 text-[12.5px] text-muted">
            Something wrong? You can ask for a return until {s.return_window_ends ? day(s.return_window_ends) : "the window closes"}.
          </p>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="mt-3 h-9 w-full rounded-full border border-line-strong text-[12.5px] font-medium hover:bg-panel"
          >
            Request a return
          </button>
        </>
      )}
      {open && !done && (
        <form
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            start(async () => {
              const items = s.returnable_items.filter((i) => (qty[i.title] ?? 0) > 0).map((i) => ({ title: i.title, quantity: qty[i.title]! }));
              if (!items.length) return setError("Choose at least one item to return.");
              const r = await portalReturnAction(slug, s.id, { reason: reason as never, notes, items });
              if (!r.ok) return setError(r.error);
              setDone(r.number);
              setOpen(false);
            });
          }}
        >
          <label className="block">
            <span className="mb-1 block text-[12px] text-muted">Why</span>
            <select value={reason} onChange={(e) => setReason(e.target.value)} className={`${field} h-10`}>
              {RETURN_REASONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          {s.returnable_items.length > 0 && (
            <fieldset className="space-y-1.5">
              <legend className="mb-1 text-[12px] text-muted">What comes back</legend>
              {s.returnable_items.map((i) => (
                <label key={i.title} className="flex items-center justify-between gap-2 text-[12.5px]">
                  <span className="min-w-0 truncate">{i.title}</span>
                  <span className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={0}
                      max={i.quantity}
                      value={qty[i.title] ?? 0}
                      onChange={(e) => setQty({ ...qty, [i.title]: Math.max(0, Math.min(i.quantity, Number(e.target.value) || 0)) })}
                      aria-label={`How many ${i.title}`}
                      className={`${field} num h-8 w-16 text-right`}
                    />
                    <span className="text-muted">of {i.quantity}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <label className="block">
            <span className="mb-1 block text-[12px] text-muted">Details (optional)</span>
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} rows={3} className={`${field} py-2`} />
          </label>
          {error && <p className="rounded-xl bg-bad-bg px-3 py-2 text-[12.5px] text-bad">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="px-2 text-[12.5px] text-muted hover:text-ink">
              Cancel
            </button>
            <button
              type="submit"
              disabled={pending}
              className="h-9 rounded-full bg-brand px-4 text-[12.5px] font-medium text-white hover:bg-brand-600"
            >
              {pending ? "Sending…" : "Send request"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
