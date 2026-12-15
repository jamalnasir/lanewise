"use client";

import clsx from "clsx";
import { AlertTriangle, ArrowLeft, Building2, Calendar, Check, FileText, MapPin, Package, Truck, Users, Warehouse } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition, type ReactNode } from "react";

import { NotificationsButton } from "@/components/shell/Notifications";
import { toast } from "@/components/shell/Toaster";
import { Button, Pill } from "@/components/ui";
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
  "h-10 w-full rounded-[10px] border border-line-strong bg-white px-3 text-[13px] outline-none transition focus:border-brand focus:ring-3 focus:ring-brand-100";

function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={clsx("block", className)}>
      <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{label}</span>
      {children}
    </label>
  );
}

function Select({ icon, value, onChange, options }: { icon?: ReactNode; value: string; onChange: (v: string) => void; options: string[] | { value: string; label: string }[] }) {
  return (
    <div className="relative">
      {icon && <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-2">{icon}</span>}
      <select value={value} onChange={(e) => onChange(e.target.value)} className={clsx(inputCls, "appearance-none pr-9", icon && "pl-9")}>
        {options.map((o) => (typeof o === "string" ? <option key={o}>{o}</option> : <option key={o.value} value={o.value}>{o.label}</option>))}
      </select>
      <svg className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted" width="12" height="12" viewBox="0 0 12 12" aria-hidden>
        <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" />
      </svg>
    </div>
  );
}

function Section({ n, title, hint, children, aside }: { n: string; title: string; hint: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="rounded-3xl bg-panel p-5">
      <div className="mb-4 flex items-start gap-3">
        <span className="num flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-ink text-[11px] font-medium text-white">{n}</span>
        <div className="flex-1">
          <h2 className="text-[15px] leading-5 font-medium">{title}</h2>
          <p className="text-[12px] text-muted">{hint}</p>
        </div>
        {aside}
      </div>
      {children}
    </section>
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

type DriverOption = { id: string; name: string; status: string; vehicle_id: string | null };
type VehicleOption = { id: string; label: string };

export function NewShipmentForm({
  customers,
  drivers,
  vehicles,
  initialCustomerId,
}: {
  customers: CustomerOption[];
  drivers: DriverOption[];
  vehicles: VehicleOption[];
  initialCustomerId?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [idemKey] = useState(() => crypto.randomUUID());

  const [customerId, setCustomerId] = useState(
    customers.find((c) => c.id === initialCustomerId)?.id ?? customers[0]?.id ?? "",
  );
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
  const [driver, setDriver] = useState("");
  const [vehicle, setVehicle] = useState("");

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
    for (const [label, st] of [["pickup", pickup], ["delivery", delivery]] as const) {
      if (!st.city.trim() || !st.region.trim()) return setError(`Add the ${label} city and ${st.country === "US" ? "state" : "state or province"}.`);
      if (st.country === "US" && !/^[A-Za-z]{2}$/.test(st.region.trim())) return setError(`Use the 2-letter state code for the ${label}, e.g. CA.`);
    }
    startTransition(async () => {
      const result = await createShipmentAction(
        {
          customer_id: customerId,
          customer_reference: po,
          pickup: {
            name: pickup.name || pickup.city,
            line1: pickup.line1.trim(),
            city: pickup.city,
            region: pickup.region.trim(),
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
            region: delivery.region.trim(),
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
          driver_name: "",
          vehicle_label: "",
          driver_id: book && driver ? driver : null,
          vehicle_id: book && vehicle ? vehicle : null,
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
    <div className="rounded-2xl bg-white p-4">
      <p className="eyebrow mb-3 flex items-center gap-2">
        {kind === "Pickup" ? <Package size={14} /> : <MapPin size={14} />} {kind}
      </p>
      <div className="grid grid-cols-2 gap-x-3 gap-y-3">
        <Field label="Location name" className="col-span-2">
          <div className="relative">
            <Warehouse size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-2" />
            <input className={clsx(inputCls, "pl-9")} value={s.name} placeholder={kind === "Delivery" ? "Store or dock" : ""} onChange={(e) => set({ ...s, name: e.target.value })} />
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
                city: "",
                region: "",
                postal: "",
              })
            }
            options={COUNTRIES}
          />
        </Field>
        <Field label="City">
          <input
            className={inputCls}
            value={s.city}
            list={s.country === "US" ? "mapped-cities" : undefined}
            autoComplete="address-level2"
            onChange={(e) => set({ ...s, city: e.target.value })}
          />
        </Field>
        <Field label={s.country === "US" ? "State" : "State / province"}>
          <input
            className={clsx(inputCls, s.country === "US" && "uppercase")}
            value={s.region}
            maxLength={s.country === "US" ? 2 : 40}
            autoComplete="address-level1"
            placeholder={s.country === "US" ? "e.g. CA" : "e.g. ON"}
            onChange={(e) => set({ ...s, region: s.country === "US" ? e.target.value.toUpperCase() : e.target.value })}
          />
        </Field>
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
            <Calendar size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-2" />
            <input type="date" className={clsx(inputCls, "pl-9")} value={s.date} onChange={(e) => set({ ...s, date: e.target.value })} />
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
        <p className="mt-3 flex items-start gap-2 text-[12px] text-warn">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" /> Receiving at many stores closes at 2:30 PM. Ask for a window ending by 2:30?
        </p>
      )}
    </div>
  );

  return (
    <>
      <header className="flex flex-wrap items-end gap-x-3 gap-y-3 pb-5">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <Link href="/shipments" aria-label="Back" className="mt-[22px] flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line-strong text-ink-2 hover:bg-panel">
            <ArrowLeft size={16} />
          </Link>
          <div className="min-w-0">
            <p className="eyebrow mb-1.5">Shipments / New</p>
            <h1 className="display">New shipment</h1>
          </div>
        </div>
        <Button onClick={() => submit(false)} disabled={pending} className="!h-10 !px-4">
          <FileText size={15} /> Save draft
        </Button>
        <Button variant="primary" onClick={() => submit(true)} disabled={pending} className="!h-10 !px-4">
          <Check size={16} strokeWidth={2.6} /> {pending ? "Creating…" : "Create shipment"}
        </Button>
        <span className="mx-1 h-8 w-px bg-line" />
        <NotificationsButton />
      </header>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="min-w-0 space-y-5">
          {error && (
            <div role="alert" className="flex items-center gap-2 rounded-2xl bg-bad-bg px-5 py-3.5 text-[13px] text-bad">
              <AlertTriangle size={17} /> {error}
            </div>
          )}

          <Section n="01" title="Customer and reference" hint="Who is shipping and how they reference it">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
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
            </div>
          </Section>

          <Section
            n="02"
            title="Pickup and delivery"
            hint={`${dist} mi · about ${minutes} min`}
          >
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {stopFields(pickup, setPickup, "Pickup")}
              {stopFields(delivery, setDelivery, "Delivery")}
            </div>
          </Section>

          <Section n="03" title="Freight and equipment" hint="What is moving and what it needs">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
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

        <datalist id="mapped-cities">
          {CITIES.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        <aside className="min-w-0 space-y-5">
          <section className="rounded-3xl bg-panel p-5">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-medium">New shipment</span>
              <Pill tone="neutral">Draft</Pill>
            </div>
            <ol className="relative mt-4 space-y-4 pl-7">
              <span className="absolute top-2 bottom-8 left-[7px] w-px bg-line-strong" />
              {[
                { s: pickup, label: "Pickup", filled: true },
                { s: delivery, label: "Deliver by", filled: false },
              ].map(({ s, label, filled }) => (
                <li key={label} className="relative">
                  <span className={clsx("absolute top-1.5 -left-7 h-[15px] w-[15px] rounded-full border-[3px]", filled ? "border-ink bg-ink" : "border-brand bg-white")} />
                  <p className="text-[13px] font-medium">{s.name || `${customer?.name ?? ""} · ${s.city}`}</p>
                  <p className="num text-[12px] text-muted">
                    {label} {new Date(`${s.date}T00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} · {s.from} to {s.to}
                  </p>
                </li>
              ))}
            </ol>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {[`${dist} mi`, `${minutes} min`, `${pallets} pallets`, equipment].map((t) => (
                <span key={t} className="num rounded-full bg-white px-2.5 py-1 text-[12px]">
                  {t}
                </span>
              ))}
            </div>
          </section>

          <section className="rounded-3xl bg-panel p-5">
            <div className="rounded-2xl bg-white p-4">
              <p className="eyebrow">Rough price</p>
              <p className="num mt-1 text-[28px] leading-8 font-semibold tracking-[-0.02em]">${rate.toLocaleString()}</p>
              <p className="mt-1 text-[12px] text-muted">
                A rule of thumb from distance and pallets, not a quote. For parcel loads, use Get rates on the shipment.
              </p>
            </div>
            <div className="mt-3 rounded-2xl bg-white p-4">
              <p className="eyebrow">Driver (optional)</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <select
                  className={inputCls}
                  value={driver}
                  aria-label="Driver"
                  onChange={(e) => {
                    setDriver(e.target.value);
                    const d = drivers.find((x) => x.id === e.target.value);
                    if (d?.vehicle_id && vehicles.some((v) => v.id === d.vehicle_id)) setVehicle(d.vehicle_id);
                  }}
                >
                  <option value="">No driver yet</option>
                  {drivers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} · {d.status.replace("_", " ")}
                    </option>
                  ))}
                </select>
                <select className={inputCls} value={vehicle} aria-label="Vehicle" onChange={(e) => setVehicle(e.target.value)}>
                  <option value="">No vehicle</option>
                  {vehicles.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
              <p className="mt-2 text-[12px] text-muted">Assigned when you create the shipment. Leave empty to assign later.</p>
            </div>
            {lateWindow && (
              <p className="mt-4 flex gap-2 text-[12px] text-ink-2">
                <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[#f59e0b]" />
                Deliveries after 2:30 PM are often tight. An earlier window leaves more room.
              </p>
            )}
          </section>

        </aside>
      </div>
    </>
  );
}
