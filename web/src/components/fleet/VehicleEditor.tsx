"use client";

import clsx from "clsx";
import { CheckCircle2, Circle, Truck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition, type InputHTMLAttributes, type ReactNode } from "react";

import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button, ButtonLink, Eyebrow, Panel, Pill } from "@/components/ui";
import type { Vehicle, VehicleIn } from "@/lib/api";
import { dispatchChecklist, FUEL_TYPES, OWNERSHIP, serviceUrgency, URGENCY_CLASS, US_STATES, VEHICLE_KINDS, VEHICLE_STATUS } from "@/lib/fleet";

import { createVehicleAction, updateVehicleAction } from "@/app/(app)/vehicles/actions";

import { Field } from "./DriverForm";

type DriverOption = { id: string; name: string; code: string };
type Form = Required<Omit<VehicleIn, "status">>;
type DateKey = "registration_expires_on" | "in_service_on" | "inspection_due_on" | "insurance_expires_on" | "next_service_on";
type NumKey = "year" | "capacity_pallets" | "odometer_mi" | "fuel_pct" | "next_service_mi" | "gvwr_lb" | "axles" | "pm_interval_mi";

function initial(v?: Vehicle): Form {
  return {
    code: v?.code ?? "",
    kind: v?.kind ?? "",
    make: v?.make ?? "",
    model: v?.model ?? "",
    year: v?.year ?? null,
    plate: v?.plate ?? "",
    vin: v?.vin ?? "",
    capacity_pallets: v?.capacity_pallets ?? null,
    odometer_mi: v?.odometer_mi ?? 0,
    fuel_pct: v?.fuel_pct ?? null,
    next_service_on: v?.next_service_on ?? null,
    next_service_mi: v?.next_service_mi ?? null,
    home_base: v?.home_base ?? "",
    notes: v?.notes ?? "",
    engine: v?.engine ?? "",
    fuel_type: v?.fuel_type ?? "diesel",
    plate_state: v?.plate_state ?? "",
    registration_expires_on: v?.registration_expires_on ?? null,
    gvwr_lb: v?.gvwr_lb ?? null,
    axles: v?.axles ?? null,
    ownership: v?.ownership ?? "owned",
    in_service_on: v?.in_service_on ?? null,
    trailer: v?.trailer ?? "",
    eld_device: v?.eld_device ?? "",
    pm_interval_mi: v?.pm_interval_mi ?? null,
    inspection_due_on: v?.inspection_due_on ?? null,
    insurance_policy: v?.insurance_policy ?? "",
    insurance_expires_on: v?.insurance_expires_on ?? null,
    toll_tag: v?.toll_tag ?? "",
  };
}

function Section({ n, title, children }: { n: string; title: string; children: ReactNode }) {
  return (
    <Panel className="p-6">
      <div className="mb-5 flex items-center gap-3">
        <span className="num flex h-8 w-8 items-center justify-center rounded-full bg-white text-[13px] font-semibold shadow-card">{n}</span>
        <p className="text-[18px] font-medium">{title}</p>
      </div>
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-3">{children}</div>
    </Panel>
  );
}

/** Full-page add / edit vehicle form with a live preview and a dispatch-readiness checklist. */
export function VehicleEditor({ vehicle, drivers, terminals }: { vehicle?: Vehicle; drivers: DriverOption[]; terminals: string[] }) {
  const router = useRouter();
  const [f, setF] = useState<Form>(() => initial(vehicle));
  const [driverId, setDriverId] = useState<string>(vehicle?.driver?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((s) => ({ ...s, [k]: v }));
  const text = (k: keyof Form, max: number, props: Partial<InputHTMLAttributes<HTMLInputElement>> = {}) => (
    <input value={(f[k] as string | null) ?? ""} maxLength={max} onChange={(e) => set(k, e.target.value as never)} className={inputClass} {...props} />
  );
  const num = (k: NumKey, props: Partial<InputHTMLAttributes<HTMLInputElement>> = {}) => (
    <input
      type="number"
      min={0}
      value={f[k] ?? ""}
      onChange={(e) => set(k, (e.target.value === "" ? (k === "odometer_mi" ? 0 : null) : Number(e.target.value)) as never)}
      className={inputClass}
      {...props}
    />
  );
  const date = (k: DateKey) => <input type="date" value={f[k] ?? ""} onChange={(e) => set(k, e.target.value || null)} className={inputClass} />;
  const terminalOptions = f.home_base && !terminals.includes(f.home_base) ? [...terminals, f.home_base] : terminals;
  const driver = drivers.find((d) => d.id === driverId);
  const checklist = dispatchChecklist(f);
  const ready = checklist.every((c) => c.ok);
  const urgency = serviceUrgency(f);
  const status = VEHICLE_STATUS[vehicle?.status ?? "in_service"]!;

  const save = () => {
    setError(null);
    const body = {
      ...f,
      plate: f.plate.toUpperCase(),
      vin: f.vin.toUpperCase(),
      plate_state: f.plate_state.toUpperCase(),
    };
    start(async () => {
      if (vehicle) {
        const { code: _code, ...patch } = body;
        void _code;
        const r = await updateVehicleAction(vehicle.id, patch, {
          from: vehicle.driver?.id ?? null,
          to: driverId || null,
        });
        if (!r.ok) return setError(r.error);
        toast("Vehicle updated");
        router.push(`/vehicles/${vehicle.id}`);
      } else {
        const r = await createVehicleAction({ ...body, status: "in_service" }, driverId || null);
        if (!r.ok) return setError(r.error);
        toast(`${r.data.code} added`);
        router.push(`/vehicles/${r.data.id}`);
      }
    });
  };

  return (
    <>
      <header className="flex items-center gap-4 pb-7">
        <div className="flex-1">
          <p className="eyebrow mb-2">Network / Vehicles</p>
          <h1 className="display">{vehicle ? `Edit ${vehicle.code}` : "Add vehicle"}</h1>
        </div>
        <ButtonLink href={vehicle ? `/vehicles/${vehicle.id}` : "/vehicles"}>Cancel</ButtonLink>
        <Button variant="primary" onClick={save} disabled={pending}>
          {pending ? "Saving…" : vehicle ? "Save changes" : "Add vehicle"}
        </Button>
      </header>
      {error && <Notice tone="bad">{error}</Notice>}

      <div className="grid grid-cols-[minmax(0,1fr)_360px] gap-5">
        <div className="min-w-0 space-y-5">
          <Section n="01" title="Vehicle">
            {!vehicle && (
              <Field label="Fleet number">
                {text("code", 20, {
                  placeholder: "Next V-number if empty",
                  className: `${inputClass} uppercase`,
                })}
              </Field>
            )}
            <Field label="Type">
              {text("kind", 60, {
                list: "vehicle-kinds",
                placeholder: "Day cab",
              })}
              <datalist id="vehicle-kinds">
                {VEHICLE_KINDS.map((k) => (
                  <option key={k} value={k} />
                ))}
              </datalist>
            </Field>
            <Field label="Make">{text("make", 60, { placeholder: "Freightliner" })}</Field>
            <Field label="Model">{text("model", 60, { placeholder: "Cascadia" })}</Field>
            <Field label="Year">{num("year", { min: 1980, max: 2100 })}</Field>
            <Field label="VIN">
              {text("vin", 17, {
                className: `${inputClass} font-mono uppercase`,
              })}
            </Field>
            <Field label="Odometer (mi)">{num("odometer_mi")}</Field>
            <Field label="Fuel (%)">{num("fuel_pct", { max: 100 })}</Field>
            <Field label="Capacity (pallets)">{num("capacity_pallets", { max: 100 })}</Field>
          </Section>

          <Section n="02" title="Registration & specs">
            <Field label="Plate">{text("plate", 20, { className: `${inputClass} uppercase` })}</Field>
            <Field label="Plate state">
              <select value={f.plate_state} onChange={(e) => set("plate_state", e.target.value)} className={inputClass}>
                <option value="">—</option>
                {US_STATES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </Field>
            <Field label="Registration expires">{date("registration_expires_on")}</Field>
            <Field label="Engine">{text("engine", 80, { placeholder: "Detroit DD15" })}</Field>
            <Field label="Fuel type">
              <select value={f.fuel_type} onChange={(e) => set("fuel_type", e.target.value as Form["fuel_type"])} className={inputClass}>
                {Object.entries(FUEL_TYPES).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="GVWR (lb)">{num("gvwr_lb", { max: 200000 })}</Field>
            <Field label="Axles">{num("axles", { min: 1, max: 12 })}</Field>
            <Field label="Ownership">
              <select value={f.ownership} onChange={(e) => set("ownership", e.target.value as Form["ownership"])} className={inputClass}>
                {Object.entries(OWNERSHIP).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="In service since">{date("in_service_on")}</Field>
          </Section>

          <Section n="03" title="Assignment & maintenance">
            <Field label="Home terminal">
              <select value={f.home_base} onChange={(e) => set("home_base", e.target.value)} className={inputClass}>
                <option value="">—</option>
                {terminalOptions.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </Field>
            <Field label="Assigned driver">
              <select value={driverId} onChange={(e) => setDriverId(e.target.value)} className={inputClass}>
                <option value="">No regular driver</option>
                {drivers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} · {d.code}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Trailer">{text("trailer", 40, { placeholder: "T-442" })}</Field>
            <Field label="ELD device">{text("eld_device", 60)}</Field>
            <Field label="PM interval (mi)">
              {num("pm_interval_mi", {
                min: 500,
                max: 100000,
                step: 500,
                placeholder: "15000",
              })}
            </Field>
            <Field label="Next service date">{date("next_service_on")}</Field>
            <Field label="Next service at (mi)">{num("next_service_mi")}</Field>
            <Field label="DOT inspection due">{date("inspection_due_on")}</Field>
            <Field label="Toll tag">{text("toll_tag", 40)}</Field>
            <Field label="Insurance policy">{text("insurance_policy", 60)}</Field>
            <Field label="Insurance expires">{date("insurance_expires_on")}</Field>
            <Field label="Notes" className="col-span-full block">
              <textarea rows={3} maxLength={2000} value={f.notes} onChange={(e) => set("notes", e.target.value)} className={`${inputClass} h-auto py-2`} />
            </Field>
          </Section>
        </div>

        <aside className="space-y-5 self-start">
          <Panel className="p-5">
            <div className="flex items-center justify-between">
              <Pill tone={status.tone}>{status.label}</Pill>
              <span className="text-[12.5px] text-muted">Preview</span>
            </div>
            <div className="mt-4 flex items-center gap-3">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-ink shadow-card">
                <Truck size={22} />
              </span>
              <div className="min-w-0 flex-1 leading-tight">
                <p className="text-[19px] font-medium uppercase">{vehicle?.code ?? (f.code || "New vehicle")}</p>
                <p className="truncate text-[13px] text-muted">
                  {[f.year, f.make, f.model].filter(Boolean).join(" ") || "—"} · {f.kind || "—"}
                </p>
              </div>
            </div>
            <dl className="mt-4 space-y-2 text-[13.5px]">
              {[
                ["Driver", driver?.name ?? "—"],
                ["Home terminal", f.home_base || "—"],
                ["Plate", f.plate ? `${f.plate.toUpperCase()}${f.plate_state ? ` · ${f.plate_state}` : ""}` : "—"],
                ["Odometer", f.odometer_mi ? `${f.odometer_mi.toLocaleString("en-US")} mi` : "—"],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3">
                  <dt className="text-muted">{k}</dt>
                  <dd className="truncate font-medium">{v}</dd>
                </div>
              ))}
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Service</dt>
                <dd className={clsx("truncate font-medium", URGENCY_CLASS[urgency.tone])}>{urgency.text}</dd>
              </div>
            </dl>
          </Panel>

          <Panel className="p-5">
            <div className="flex items-center justify-between">
              <Eyebrow>Ready for dispatch</Eyebrow>
              <Pill tone={ready ? "ok" : "warn"}>{ready ? "Ready" : `${checklist.filter((c) => !c.ok).length} to do`}</Pill>
            </div>
            <ul className="mt-3 space-y-3 text-[14px]">
              {checklist.map((c) => (
                <li key={c.label} className="flex items-start gap-2.5">
                  {c.ok ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-ok" /> : <Circle size={16} className="mt-0.5 shrink-0 text-faint" />}
                  <span className="leading-tight">
                    <span className="block">{c.label}</span>
                    <span className={clsx("text-[12.5px]", c.ok ? "text-muted" : "text-warn")}>{c.note}</span>
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-[12.5px] text-muted">For information only: it doesn&apos;t block saving or dispatch.</p>
          </Panel>
        </aside>
      </div>
    </>
  );
}
