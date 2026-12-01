"use client";

import clsx from "clsx";
import { AlertTriangle, ArrowLeft, Building2, Calendar, Check, FileText, Lock, Mail, Package, Receipt, Truck, Users, Warehouse } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition, type ReactNode } from "react";

import { NotificationsButton } from "@/components/shell/Notifications";
import { toast } from "@/components/shell/Toaster";
import { AgentOrb, Avatar, Button, Pill } from "@/components/ui";
import { CITY_COORDS } from "@/lib/geo";

import { createShipmentAction } from "./actions";

type CustomerOption = { id: string; name: string; contacts: string[]; terms: string };

const CITIES = Object.keys(CITY_COORDS).sort();
const EQUIPMENT = ["Dry van 53'", "Box truck 26'", "Reefer 53'", "Flatbed 48'", "Sprinter"];

// Destinations outside the US get carrier labels with a customs declaration.
const COUNTRIES = [
  { value: "US", label: "United States" },
  { value: "CA", label: "Canada" },
  { value: "MX", label: "Mexico" },
  { value: "GB", label: "United Kingdom" },
  { value: "DE", label: "Germany" },
  { value: "FR", label: "France" },
  { value: "NL", label: "Netherlands" },
  { value: "AU", label: "Australia" },
  { value: "JP", label: "Japan" },
  { value: "AE", label: "United Arab Emirates" },
];

function miles(a: string, b: string) {
  if (!CITY_COORDS[a] || !CITY_COORDS[b]) return 0; // outside the mapped lanes
  const [lng1, lat1] = CITY_COORDS[a];
  const [lng2, lat2] = CITY_COORDS[b];
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return Math.round(3959 * 2 * Math.asin(Math.sqrt(h)) * 1.25); // straight line × road factor
}

const tomorrow = () => {
  const d = new Date(Date.now() + 86400000);
  return d.toISOString().slice(0, 10);
};

/* ---------- small form primitives ---------- */

const inputCls =
  "h-12 w-full rounded-xl border border-line bg-white px-3.5 text-[15px] outline-none transition focus:border-brand focus:ring-4 focus:ring-brand-100";

function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={clsx("block", className)}>
      <span className="mb-1.5 block text-[13.5px] text-muted">{label}</span>
      {children}
    </label>
  );
}

function Select({ icon, value, onChange, options }: { icon?: ReactNode; value: string; onChange: (v: string) => void; options: string[] | { value: string; label: string }[] }) {
  return (
    <div className="relative">
      {icon && <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-2">{icon}</span>}
      <select value={value} onChange={(e) => onChange(e.target.value)} className={clsx(inputCls, "appearance-none pr-10", icon && "pl-10")}>
        {options.map((o) => (typeof o === "string" ? <option key={o}>{o}</option> : <option key={o.value} value={o.value}>{o.label}</option>))}
      </select>
      <svg className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-muted" width="12" height="12" viewBox="0 0 12 12" aria-hidden>
        <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" />
      </svg>
    </div>
  );
}

function Section({ n, title, hint, children, aside }: { n: string; title: string; hint: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="rounded-3xl bg-panel p-6">
      <div className="mb-5 flex items-start gap-3.5">
        <span className="num flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-ink text-[13px] font-semibold text-white">{n}</span>
        <div className="flex-1">
          <h2 className="text-[18px] font-medium tracking-[-0.01em]">{title}</h2>
          <p className="text-[13.5px] text-muted">{hint}</p>
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={clsx("relative h-7 w-12 shrink-0 rounded-full transition-colors", on ? "bg-brand" : "bg-line-strong")}
    >
      <span className={clsx("absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all", on ? "left-6" : "left-1")} />
    </button>
  );
}

/* ---------- form ---------- */

type Stop = {
  name: string;
  line1: string;
  city: string;
  region: string;
  country: string;
  postal: string;
  phone: string;
  date: string;
  from: string;
  to: string;
};

export function NewShipmentForm({ customers }: { customers: CustomerOption[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [idemKey] = useState(() => crypto.randomUUID());

  const [customerId, setCustomerId] = useState(customers[0]?.id ?? "");
  const customer = customers.find((c) => c.id === customerId);
  const [contact, setContact] = useState(customer?.contacts[0] ?? "");
  const [po, setPo] = useState("");
  const [pickup, setPickup] = useState<Stop>({ name: "Oakland DC · Dock 4", line1: "1450 Maritime St", city: "Oakland", region: "CA", country: "US", postal: "94607", phone: "", date: tomorrow(), from: "08:00", to: "10:00" });
  const [delivery, setDelivery] = useState<Stop>({ name: "", line1: "", city: "San Jose", region: "CA", country: "US", postal: "", phone: "", date: tomorrow(), from: "13:00", to: "15:00" });
  const [pallets, setPallets] = useState(12);
  const [weight, setWeight] = useState(7400);
  const [dims, setDims] = useState({ l: "", w: "", h: "" });
  const [commodity, setCommodity] = useState("Consumer electronics");
  const [equipment, setEquipment] = useState(EQUIPMENT[0]!);
  const [notes, setNotes] = useState("");
  const [assignDriver, setAssignDriver] = useState(true);
  const [notifyBooking, setNotifyBooking] = useState(true);
  const [notifySms, setNotifySms] = useState(true);

  const dist = useMemo(() => miles(pickup.city, delivery.city), [pickup.city, delivery.city]);
  const minutes = Math.round((dist / 45) * 60);
  // Suggested rate: lane baseline until the rating module prices dedicated freight.
  const rate = Math.round(180 + dist * 9.6 + pallets * 6);
  const lateWindow = delivery.to > "14:30";

  const toIso = (date: string, time: string) => new Date(`${date}T${time}:00`).toISOString();

  const submit = (book: boolean) => {
    setError(null);
    if (!customerId) return setError("Choose a customer.");
    if (pickup.city === delivery.city && pickup.country === delivery.country) return setError("Pickup and delivery are in the same city.");
    if (delivery.country !== "US" && (!delivery.city.trim() || !delivery.region.trim()))
      return setError("Add the delivery city and state or province.");
    startTransition(async () => {
      const result = await createShipmentAction(
        {
          customer_id: customerId,
          customer_reference: po,
          pickup: {
            name: pickup.name || pickup.city,
            line1: pickup.line1.trim(),
            city: pickup.city,
            region: pickup.country === "US" ? "CA" : pickup.region.trim(),
            postal_code: pickup.postal.trim(),
            country: pickup.country,
            phone: pickup.phone.trim(),
            contact: "",
            window_start: toIso(pickup.date, pickup.from),
            window_end: toIso(pickup.date, pickup.to),
          },
          delivery: {
            name: delivery.name || `${customer?.name} · ${delivery.city}`,
            line1: delivery.line1.trim(),
            city: delivery.city,
            region: delivery.country === "US" ? "CA" : delivery.region.trim(),
            postal_code: delivery.postal.trim(),
            country: delivery.country,
            phone: delivery.phone.trim(),
            contact: contact === "—" ? "" : contact,
            window_start: toIso(delivery.date, delivery.from),
            window_end: toIso(delivery.date, delivery.to),
          },
          pallets,
          weight_lb: weight,
          length_in: dims.l ? dims.l : null,
          width_in: dims.w ? dims.w : null,
          height_in: dims.h ? dims.h : null,
          commodity,
          equipment,
          special_instructions: notes,
          distance_mi: dist,
          route_label: "",
          driver_name: book && assignDriver ? "Michael Ortiz" : "",
          vehicle_label: book && assignDriver ? "V-184 · Day cab" : "",
          book,
        },
        `${idemKey}-${book ? "book" : "draft"}`,
      );
      if (!result.ok) return setError(result.error);
      toast(`${result.number} ${book ? "created" : "saved as draft"}`, result.driver ? `${result.driver} assigned` : undefined);
      router.push("/shipments");
    });
  };

  const stopFields = (s: Stop, set: (s: Stop) => void, kind: "Pickup" | "Delivery") => (
    <div className="rounded-2xl bg-white p-5 shadow-card">
      <p className="eyebrow mb-4 flex items-center gap-2">
        <Package size={15} /> {kind}
      </p>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Location name" className="col-span-2">
          <div className="relative">
            <Warehouse size={17} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-2" />
            <input className={clsx(inputCls, "pl-10")} value={s.name} placeholder={kind === "Delivery" ? "Store or dock" : ""} onChange={(e) => set({ ...s, name: e.target.value })} />
          </div>
        </Field>
        <Field label="Street address" className="col-span-2">
          <input
            className={inputCls}
            value={s.line1}
            autoComplete="street-address"
            placeholder="Needed for carrier labels"
            onChange={(e) => set({ ...s, line1: e.target.value })}
          />
        </Field>
        <Field label="Country" className="col-span-2">
          <Select
            value={s.country}
            onChange={(country) =>
              set({
                ...s,
                country,
                city: country === "US" ? (CITIES.includes(s.city) ? s.city : CITIES[0]!) : "",
                region: country === "US" ? "CA" : "",
                postal: "",
              })
            }
            options={COUNTRIES}
          />
        </Field>
        {s.country === "US" ? (
          <Field label="City">
            <Select value={s.city} onChange={(city) => set({ ...s, city })} options={CITIES} />
          </Field>
        ) : (
          <>
            <Field label="City">
              <input className={inputCls} value={s.city} autoComplete="address-level2" onChange={(e) => set({ ...s, city: e.target.value })} />
            </Field>
            <Field label="State / province">
              <input
                className={inputCls}
                value={s.region}
                maxLength={40}
                autoComplete="address-level1"
                placeholder="e.g. ON"
                onChange={(e) => set({ ...s, region: e.target.value })}
              />
            </Field>
          </>
        )}
        <Field label="Postal code">
          <input
            className={clsx(inputCls, "num")}
            value={s.postal}
            inputMode={s.country === "US" ? "numeric" : "text"}
            autoComplete="postal-code"
            maxLength={10}
            onChange={(e) => set({ ...s, postal: e.target.value })}
          />
        </Field>
        <Field label="Phone (optional)">
          <input className={inputCls} type="tel" value={s.phone} autoComplete="tel" onChange={(e) => set({ ...s, phone: e.target.value })} />
        </Field>
        <Field label="Date">
          <div className="relative">
            <Calendar size={17} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-2" />
            <input type="date" className={clsx(inputCls, "pl-10")} value={s.date} onChange={(e) => set({ ...s, date: e.target.value })} />
          </div>
        </Field>
        <Field label="Window" className="col-span-2">
          <div className={clsx("flex items-center gap-2 rounded-xl", kind === "Delivery" && lateWindow && "ring-2 ring-[#f59e0b]/60")}>
            <input type="time" aria-label={`${kind} window start`} className={inputCls} value={s.from} onChange={(e) => set({ ...s, from: e.target.value })} />
            <span className="text-muted">–</span>
            <input type="time" aria-label={`${kind} window end`} className={inputCls} value={s.to} onChange={(e) => set({ ...s, to: e.target.value })} />
          </div>
        </Field>
      </div>
      {kind === "Delivery" && lateWindow && (
        <p className="mt-3 flex items-start gap-2 text-[13.5px] text-warn">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" /> Receiving at many stores closes at 2:30 PM. Ask for a window ending by 2:30?
        </p>
      )}
    </div>
  );

  return (
    <>
      <header className="flex items-center gap-5 pb-7">
        <Link href="/shipments" aria-label="Back" className="flex h-12 w-12 items-center justify-center rounded-full border border-line-strong text-ink-2 hover:bg-panel">
          <ArrowLeft size={20} />
        </Link>
        <div className="flex-1">
          <p className="eyebrow mb-2">Shipments / New</p>
          <h1 className="display">New shipment</h1>
        </div>
        <Button onClick={() => submit(false)} disabled={pending}>
          <FileText size={17} /> Save draft
        </Button>
        <Button variant="primary" onClick={() => submit(true)} disabled={pending}>
          <Check size={18} strokeWidth={2.6} /> {pending ? "Creating…" : "Create shipment"}
        </Button>
        <span className="mx-1 h-8 w-px bg-line" />
        <NotificationsButton />
      </header>

      <div className="grid grid-cols-12 gap-5">
        <div className="col-span-12 space-y-5 xl:col-span-8">
          <div className="ai-surface flex items-center gap-4 rounded-3xl px-6 py-5">
            <AgentOrb size={40} />
            <div className="flex-1">
              <p className="text-[15.5px] font-medium">Fill this form from a rate confirmation or an email</p>
              <p className="text-[13.5px] text-muted">The Booking Agent reads the document and fills the fields; filled fields are tinted violet for you to check.</p>
            </div>
            <Pill tone="neutral">Phase 2</Pill>
            <span className="flex h-10 items-center gap-2 rounded-full bg-white px-4 text-[14px] text-muted">
              <FileText size={16} /> Upload file
            </span>
            <span className="flex h-10 items-center gap-2 rounded-full px-2 text-[14px] text-muted">
              <Mail size={16} /> Paste email
            </span>
          </div>

          {error && (
            <div role="alert" className="flex items-center gap-2 rounded-2xl bg-bad-bg px-5 py-3.5 text-[14.5px] text-bad">
              <AlertTriangle size={17} /> {error}
            </div>
          )}

          <Section n="01" title="Customer and reference" hint="Who is shipping and how they reference it">
            <div className="grid grid-cols-4 gap-4">
              <Field label="Customer">
                <Select
                  icon={<Building2 size={17} />}
                  value={customerId}
                  onChange={(id) => {
                    setCustomerId(id);
                    setContact(customers.find((c) => c.id === id)?.contacts[0] ?? "");
                  }}
                  options={customers.map((c) => ({ value: c.id, label: c.name }))}
                />
              </Field>
              <Field label="Contact">
                <Select icon={<Users size={17} />} value={contact} onChange={setContact} options={customer?.contacts.length ? customer.contacts : ["—"]} />
              </Field>
              <Field label="Customer PO">
                <input className={inputCls} value={po} onChange={(e) => setPo(e.target.value)} placeholder="e.g. 77341-118" />
              </Field>
              <Field label="Bill to">
                <Select icon={<Receipt size={17} />} value="ap" onChange={() => {}} options={[{ value: "ap", label: `AP · ${customer?.terms ?? "Net 30"}` }]} />
              </Field>
            </div>
          </Section>

          <Section
            n="02"
            title="Pickup and delivery"
            hint={`${dist} mi · about ${minutes} min`}
            aside={<span className="text-[14px] font-medium text-faint" title="Multi-stop: Phase 1">Add a stop</span>}
          >
            <div className="grid grid-cols-2 gap-4">
              {stopFields(pickup, setPickup, "Pickup")}
              {stopFields(delivery, setDelivery, "Delivery")}
            </div>
          </Section>

          <Section n="03" title="Freight and equipment" hint="What is moving and what it needs">
            <div className="grid grid-cols-4 gap-4">
              <Field label="Pallets">
                <input type="number" min={0} className={clsx(inputCls, "num")} value={pallets} onChange={(e) => setPallets(Number(e.target.value))} />
              </Field>
              <Field label="Weight (lb)">
                <input type="number" min={1} className={clsx(inputCls, "num")} value={weight} onChange={(e) => setWeight(Number(e.target.value))} />
              </Field>
              <Field label="Commodity">
                <input className={inputCls} value={commodity} onChange={(e) => setCommodity(e.target.value)} />
              </Field>
              <Field label="Equipment">
                <Select icon={<Truck size={17} />} value={equipment} onChange={setEquipment} options={EQUIPMENT} />
              </Field>
              <Field label="Package size (inches, optional)" className="col-span-2">
                <div className="flex items-center gap-2">
                  {(["l", "w", "h"] as const).map((k, i) => (
                    <span key={k} className="flex flex-1 items-center gap-2">
                      {i > 0 && <span className="text-muted">×</span>}
                      <input
                        type="number"
                        min={1}
                        max={200}
                        aria-label={{ l: "Length", w: "Width", h: "Height" }[k]}
                        placeholder={{ l: "L", w: "W", h: "H" }[k]}
                        className={clsx(inputCls, "num")}
                        value={dims[k]}
                        onChange={(e) => setDims({ ...dims, [k]: e.target.value })}
                      />
                    </span>
                  ))}
                </div>
              </Field>
              <Field label="Special instructions" className="col-span-2">
                <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Call receiving 30 min out. No lift gate needed." />
              </Field>
            </div>
          </Section>
        </div>

        <aside className="col-span-12 space-y-5 xl:col-span-4">
          <section className="rounded-3xl bg-panel p-6">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[14px] text-muted">New shipment</span>
              <Pill tone="neutral">Draft</Pill>
            </div>
            <ol className="relative mt-5 space-y-5 pl-7">
              <span className="absolute top-2 bottom-8 left-[7px] w-px bg-line-strong" />
              {[
                { s: pickup, label: "Pickup", filled: true },
                { s: delivery, label: "Deliver by", filled: false },
              ].map(({ s, label, filled }) => (
                <li key={label} className="relative">
                  <span className={clsx("absolute top-1.5 -left-7 h-[15px] w-[15px] rounded-full border-[3px]", filled ? "border-ink bg-ink" : "border-brand bg-white")} />
                  <p className="text-[15.5px] font-medium">{s.name || `${customer?.name ?? ""} · ${s.city}`}</p>
                  <p className="num text-[13.5px] text-muted">
                    {label} {new Date(`${s.date}T00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} · {s.from} to {s.to}
                  </p>
                </li>
              ))}
            </ol>
            <div className="mt-5 flex flex-wrap gap-2">
              {[`${dist} mi`, `${minutes} min`, `${pallets} pallets`, equipment].map((t) => (
                <span key={t} className="num rounded-full bg-white px-3 py-1.5 text-[13px] shadow-card">
                  {t}
                </span>
              ))}
            </div>
          </section>

          <section className="ai-surface rounded-3xl p-6">
            <div className="flex items-center gap-2.5">
              <AgentOrb />
              <span className="text-[12px] font-semibold uppercase tracking-[0.08em] text-brand">Dispatch agent suggests</span>
              <span className="text-[13px] text-muted">· lane baseline</span>
            </div>
            <div className="mt-4 rounded-2xl bg-white p-5">
              <p className="eyebrow">Suggested rate</p>
              <div className="mt-1 flex items-center justify-between">
                <span className="num text-[34px] tracking-[-0.02em]">${rate.toLocaleString()}</span>
                <span className="rounded-full border border-line-strong px-3.5 py-1.5 text-[13.5px] font-medium">Use rate</span>
              </div>
              <div className="mt-3 h-1.5 rounded-full bg-panel-2">
                <div className="ml-[18%] h-full w-[62%] rounded-full bg-brand/70" />
              </div>
              <p className="num mt-2 text-[13px] text-muted">
                Market ${Math.round(rate * 0.92)} to ${Math.round(rate * 1.13)} on this lane · last 30 days
              </p>
            </div>
            <div className="mt-3 rounded-2xl bg-white p-5">
              <div className="flex items-center gap-3">
                <Avatar name="Michael Ortiz" size={42} />
                <div className="flex-1 leading-tight">
                  <p className="text-[15px] font-medium">Michael Ortiz</p>
                  <p className="text-[13px] text-muted">V-184 · Day cab · free 11:30 AM</p>
                </div>
                <Pill tone="ok">98.9% on time</Pill>
              </div>
              <label className="mt-4 flex items-center gap-2.5 text-[14px]">
                <input type="checkbox" checked={assignDriver} onChange={(e) => setAssignDriver(e.target.checked)} className="h-[18px] w-[18px] accent-brand" />
                Assign Michael when I create this shipment
              </label>
            </div>
            {lateWindow && (
              <p className="mt-4 flex gap-2 text-[13.5px] text-ink-2">
                <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[#f59e0b]" />
                Traffic on this lane slows after 2 PM. An earlier window keeps the delivery safe.
              </p>
            )}
          </section>

          <section className="rounded-3xl bg-panel p-6">
            <p className="text-[17px] font-medium">Customer updates</p>
            <div className="mt-4 divide-y divide-line">
              <div className="flex items-center gap-4 py-3.5">
                <div className="flex-1">
                  <p className="text-[15px] font-medium">Booking confirmation</p>
                  <p className="text-[13.5px] text-muted">Email to {contact || "the contact"} with the PO and window</p>
                </div>
                <Toggle on={notifyBooking} onChange={setNotifyBooking} label="Booking confirmation" />
              </div>
              <div className="flex items-center gap-4 py-3.5">
                <div className="flex-1">
                  <p className="text-[15px] font-medium">ETA updates by SMS</p>
                  <p className="text-[13.5px] text-muted">Sent by Customer Agent under policy C-2</p>
                </div>
                <Toggle on={notifySms} onChange={setNotifySms} label="ETA updates by SMS" />
              </div>
            </div>
            <p className="mt-4 flex items-center gap-2 text-[13px] text-muted">
              <Lock size={14} /> Nothing is sent or assigned until you create the shipment.
            </p>
          </section>
        </aside>
      </div>
    </>
  );
}
