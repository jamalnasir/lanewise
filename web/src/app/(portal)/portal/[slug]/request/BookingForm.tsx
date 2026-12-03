"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";

import type { PortalBookingIn } from "@/lib/portal";

import { portalBookingAction } from "../../actions";

const field = "h-10 w-full rounded-xl border border-line bg-white px-3 text-[13px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100";

type Stop = {
  name: string;
  contact: string;
  line1: string;
  city: string;
  region: string;
  postal_code: string;
  phone: string;
  date: string;
  from: string;
  to: string;
};
const empty: Stop = { name: "", contact: "", line1: "", city: "", region: "", postal_code: "", phone: "", date: "", from: "09:00", to: "12:00" };

function Label({ text, children, className }: { text: string; children: ReactNode; className?: string }) {
  return (
    <label className={className}>
      <span className="mb-1 block text-[12px] text-muted">{text}</span>
      {children}
    </label>
  );
}

/** Local date + time (the visitor's own zone) as an ISO timestamp with an offset. */
const at = (date: string, time: string) => new Date(`${date}T${time}`).toISOString();

function StopFields({ title, value, onChange }: { title: string; value: Stop; onChange: (s: Stop) => void }) {
  const set = (k: keyof Stop) => (e: { target: { value: string } }) => onChange({ ...value, [k]: e.target.value });
  return (
    <fieldset className="space-y-3 rounded-2xl bg-panel p-4">
      <legend className="sr-only">{title}</legend>
      <p className="text-[13px] font-medium">{title}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Label text="Company or place">
          <input required maxLength={160} value={value.name} onChange={set("name")} className={field} />
        </Label>
        <Label text="Contact (optional)">
          <input maxLength={120} value={value.contact} onChange={set("contact")} className={field} />
        </Label>
        <Label text="Street address" className="sm:col-span-2">
          <input required maxLength={160} value={value.line1} onChange={set("line1")} className={field} autoComplete="street-address" />
        </Label>
        <Label text="City">
          <input required maxLength={120} value={value.city} onChange={set("city")} className={field} />
        </Label>
        <div className="grid grid-cols-2 gap-3">
          <Label text="State">
            <input required maxLength={40} value={value.region} onChange={set("region")} className={field} placeholder="CA" />
          </Label>
          <Label text="ZIP">
            <input required maxLength={20} value={value.postal_code} onChange={set("postal_code")} className={field} />
          </Label>
        </div>
        <Label text="Phone (optional)">
          <input maxLength={30} value={value.phone} onChange={set("phone")} className={field} inputMode="tel" />
        </Label>
        <div className="grid grid-cols-[1.3fr_1fr_1fr] gap-2">
          <Label text="Date">
            <input required type="date" value={value.date} onChange={set("date")} className={field} />
          </Label>
          <Label text="From">
            <input required type="time" value={value.from} onChange={set("from")} className={field} />
          </Label>
          <Label text="To">
            <input required type="time" value={value.to} onChange={set("to")} className={field} />
          </Label>
        </div>
      </div>
    </fieldset>
  );
}

export function BookingForm({ slug }: { slug: string }) {
  const router = useRouter();
  const [pickup, setPickup] = useState<Stop>(empty);
  const [delivery, setDelivery] = useState<Stop>({ ...empty, from: "13:00", to: "17:00" });
  const [ref, setRef] = useState("");
  const [pallets, setPallets] = useState("");
  const [weight, setWeight] = useState("");
  const [commodity, setCommodity] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const stop = (s: Stop) => ({
    name: s.name.trim(),
    contact: s.contact.trim(),
    line1: s.line1.trim(),
    city: s.city.trim(),
    region: s.region.trim(),
    postal_code: s.postal_code.trim(),
    phone: s.phone.trim(),
    window_start: at(s.date, s.from),
    window_end: at(s.date, s.to),
  });

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        if (
          `${pickup.date}T${pickup.to}` <= `${pickup.date}T${pickup.from}` ||
          `${delivery.date}T${delivery.to}` <= `${delivery.date}T${delivery.from}`
        ) {
          return setError("Each window must end after it starts.");
        }
        const body: PortalBookingIn = {
          customer_reference: ref.trim(),
          pickup: stop(pickup) as PortalBookingIn["pickup"],
          delivery: stop(delivery) as PortalBookingIn["delivery"],
          pallets: Number(pallets) || 0,
          weight_lb: Number(weight),
          commodity: commodity.trim(),
          notes: notes.trim(),
        };
        start(async () => {
          const r = await portalBookingAction(slug, body);
          if (!r.ok) return setError(r.error);
          router.push(`/portal/${slug}?tab=requests&sent=${encodeURIComponent(r.number)}`);
        });
      }}
    >
      <StopFields title="Pick up from" value={pickup} onChange={setPickup} />
      <StopFields title="Deliver to" value={delivery} onChange={setDelivery} />
      <fieldset className="grid gap-3 rounded-2xl bg-panel p-4 sm:grid-cols-4">
        <legend className="sr-only">What&apos;s shipping</legend>
        <Label text="Your reference (PO)">
          <input maxLength={80} value={ref} onChange={(e) => setRef(e.target.value)} className={field} />
        </Label>
        <Label text="Pallets">
          <input type="number" min={0} max={60} value={pallets} onChange={(e) => setPallets(e.target.value)} className={field} />
        </Label>
        <Label text="Weight (lb)">
          <input required type="number" min={1} max={100000} value={weight} onChange={(e) => setWeight(e.target.value)} className={field} />
        </Label>
        <Label text="Contents">
          <input maxLength={120} value={commodity} onChange={(e) => setCommodity(e.target.value)} className={field} placeholder="e.g. Apparel" />
        </Label>
        <Label text="Notes for the team (optional)" className="sm:col-span-4">
          <textarea
            maxLength={2000}
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full rounded-xl border border-line bg-white px-3 py-2 text-[13px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100"
            placeholder="Dock hours, lift gate, call ahead…"
          />
        </Label>
      </fieldset>
      {error && <p className="rounded-xl bg-bad-bg px-3 py-2.5 text-[13px] text-bad">{error}</p>}
      <div className="flex items-center justify-end gap-3">
        <button type="button" onClick={() => router.back()} className="px-2 text-[13px] text-muted hover:text-ink">
          Cancel
        </button>
        <button type="submit" disabled={pending} className="h-10 rounded-full bg-brand px-5 text-[13px] font-medium text-white hover:bg-brand-600">
          {pending ? "Sending…" : "Send request"}
        </button>
      </div>
    </form>
  );
}
