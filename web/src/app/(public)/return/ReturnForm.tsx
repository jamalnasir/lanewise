"use client";

import { ArrowLeft, CheckCircle2, PackageSearch, Undo2 } from "lucide-react";
import { useState, useTransition, type FormEvent } from "react";

import { inputClass, Notice } from "@/components/forms";
import { useTimeZone } from "@/components/TimeZone";
import { Button } from "@/components/ui";
import type { ReturnLookup, ReturnReason } from "@/lib/api";
import { fmtDate } from "@/lib/format";

import { lookupAction, requestAction } from "./actions";

type Parcel = { tracking: string; postal: string; info: ReturnLookup };

function Card({ children }: { children: React.ReactNode }) {
  return <div className="rounded-[28px] bg-white p-8 shadow-card">{children}</div>;
}

export function ReturnForm() {
  const tz = useTimeZone();
  const [parcel, setParcel] = useState<Parcel | null>(null);
  const [done, setDone] = useState<{ number: string; email: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const find = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const tracking = String(f.get("tracking") ?? "").trim();
    const postal = String(f.get("postal") ?? "").trim();
    setError(null);
    start(async () => {
      const r = await lookupAction(tracking, postal);
      if (r.ok) setParcel({ tracking, postal, info: r.data });
      else setError(r.error);
    });
  };

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!parcel) return;
    const f = new FormData(e.currentTarget);
    const items = parcel.info.items
      .map((it, i) => ({ title: it.title, quantity: Number(f.get(`qty-${i}`) || 0) }))
      .filter((it) => it.quantity > 0);
    if (items.length === 0) return setError("Choose at least one item to return.");
    const email = String(f.get("email") ?? "").trim();
    setError(null);
    start(async () => {
      const r = await requestAction({
        tracking_number: parcel.tracking,
        postal_code: parcel.postal,
        reason: f.get("reason") as ReturnReason,
        notes: String(f.get("notes") ?? ""),
        items,
        email,
      });
      if (r.ok) setDone({ number: r.number, email });
      else setError(r.error);
    });
  };

  if (done) {
    return (
      <Card>
        <CheckCircle2 size={40} className="text-ok" />
        <h1 className="mt-4 text-[26px] font-medium tracking-[-0.02em]">Return requested</h1>
        <p className="mt-2 text-[15px] text-ink-2">
          Your request number is <span className="font-medium">{done.number}</span>. We sent a confirmation to{" "}
          {done.email}. Once {parcel?.info.company} approves it, you&apos;ll get an email with a prepaid return label to
          print.
        </p>
      </Card>
    );
  }

  if (!parcel) {
    return (
      <Card>
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand">
          <PackageSearch size={24} />
        </span>
        <h1 className="mt-4 text-[26px] font-medium tracking-[-0.02em]">Return a parcel</h1>
        <p className="mt-1 text-[15px] text-muted">
          Enter the tracking number from your shipping email and the postal code it was delivered to.
        </p>
        <form onSubmit={find} className="mt-6 space-y-4">
          {error && <Notice tone="bad">{error}</Notice>}
          <label className="block">
            <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Tracking number</span>
            <input name="tracking" required minLength={4} maxLength={64} autoComplete="off" spellCheck={false} className={`${inputClass} font-mono uppercase`} />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Delivery postal code</span>
            <input name="postal" required minLength={2} maxLength={20} autoComplete="postal-code" className={`${inputClass} uppercase`} />
          </label>
          <Button type="submit" variant="primary" disabled={pending} className="w-full justify-center">
            {pending ? "Looking it up…" : "Find my parcel"}
          </Button>
        </form>
      </Card>
    );
  }

  const info = parcel.info;
  return (
    <Card>
      <button
        type="button"
        onClick={() => {
          setParcel(null);
          setError(null);
        }}
        className="mb-4 flex items-center gap-1 text-[13.5px] text-muted hover:text-ink"
      >
        <ArrowLeft size={15} /> Different parcel
      </button>
      <p className="eyebrow">{info.company}</p>
      <h1 className="mt-1 text-[24px] font-medium tracking-[-0.02em]">Return parcel {info.tracking_number}</h1>
      <p className="mt-1 text-[14px] text-muted">
        Delivered to {info.city}
        {info.delivered_at ? ` on ${fmtDate(info.delivered_at, tz)}` : ""}
        {info.window_ends && info.returnable ? ` · returns accepted until ${fmtDate(info.window_ends, tz)}` : ""}
      </p>

      {!info.returnable ? (
        <div className="mt-6">
          <Notice tone="info">{info.not_returnable_reason}</Notice>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-6 space-y-4">
          {error && <Notice tone="bad">{error}</Notice>}
          <fieldset>
            <legend className="mb-1.5 text-[13.5px] font-medium text-ink-2">What are you sending back?</legend>
            <ul className="divide-y divide-line rounded-2xl bg-panel">
              {info.items.map((it, i) => (
                <li key={it.title} className="flex items-center gap-3 px-4 py-2.5">
                  <span className="min-w-0 flex-1 truncate text-[14.5px]">{it.title}</span>
                  <input
                    name={`qty-${i}`}
                    type="number"
                    min={0}
                    max={it.quantity}
                    defaultValue={it.quantity}
                    aria-label={`How many ${it.title}`}
                    className={`${inputClass} !h-9 !w-20 shrink-0 text-right`}
                  />
                  <span className="w-12 text-[13px] text-muted">of {it.quantity}</span>
                </li>
              ))}
            </ul>
          </fieldset>
          <label className="block">
            <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Why?</span>
            <select name="reason" required defaultValue="" className={inputClass}>
              <option value="" disabled>
                Choose a reason
              </option>
              {info.reasons.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Anything else? (optional)</span>
            <textarea name="notes" rows={3} maxLength={2000} className={`${inputClass} h-auto py-2`} />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Your email</span>
            <input name="email" type="email" required autoComplete="email" className={inputClass} />
            <span className="mt-1 block text-[12.5px] text-muted">We&apos;ll send the return label here.</span>
          </label>
          <Button type="submit" variant="primary" disabled={pending} className="w-full justify-center">
            <Undo2 size={16} /> {pending ? "Sending…" : "Request return"}
          </Button>
        </form>
      )}
    </Card>
  );
}
