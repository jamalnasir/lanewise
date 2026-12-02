"use client";

import clsx from "clsx";
import { Camera, Check, CheckCircle2, Circle, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type InputHTMLAttributes } from "react";

import { Notice } from "@/components/forms";
import { Topbar } from "@/components/shell/Topbar";
import { toast } from "@/components/shell/Toaster";
import { TruckArt, VehiclePhoto } from "@/components/tracking/TruckArt";
import { Button, ButtonLink, Pill } from "@/components/ui";
import type { Vehicle, VehicleIn } from "@/lib/api";
import { dispatchChecklist, FUEL_TYPES, OWNERSHIP, serviceUrgency, URGENCY_CLASS, US_STATES, VEHICLE_KINDS, VEHICLE_STATUS } from "@/lib/fleet";

import { createVehicleAction, deleteVehiclePhotoAction, updateVehicleAction, uploadVehiclePhotoAction } from "@/app/(app)/vehicles/actions";

import { DotPill, fieldClass, FormField as Field, FormSection } from "./FleetUI";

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

/** Full-page add / edit vehicle form with a live preview and a dispatch-readiness checklist. */
export function VehicleEditor({ vehicle, drivers, terminals }: { vehicle?: Vehicle; drivers: DriverOption[]; terminals: string[] }) {
  const router = useRouter();
  const [f, setF] = useState<Form>(() => initial(vehicle));
  const [driverId, setDriverId] = useState<string>(vehicle?.driver?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // The photo: a newly picked file (previewed locally), or removing the saved one. Both are
  // applied after the vehicle itself is saved, so a new vehicle can have a photo too.
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null);
  const [dropPhoto, setDropPhoto] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);
  useEffect(() => () => (photo ? URL.revokeObjectURL(photo.url) : undefined), [photo]);
  const pickPhoto = (file: File) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) return toast("Use a JPEG, PNG or WebP photo");
    if (file.size > 8 * 1024 * 1024) return toast("The photo must be 8 MB or smaller");
    setPhoto({ file, url: URL.createObjectURL(file) });
    setDropPhoto(false);
  };
  const savedPhoto = vehicle?.has_photo && !dropPhoto;
  const applyPhoto = async (id: string) => {
    if (photo) {
      const form = new FormData();
      form.set("photo", photo.file);
      const r = await uploadVehiclePhotoAction(id, form);
      if (!r.ok) toast("The vehicle is saved, but the photo wasn't", r.error);
    } else if (dropPhoto && vehicle?.has_photo) {
      await deleteVehiclePhotoAction(id);
    }
  };
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((s) => ({ ...s, [k]: v }));
  const text = (k: keyof Form, max: number, props: Partial<InputHTMLAttributes<HTMLInputElement>> = {}) => (
    <input value={(f[k] as string | null) ?? ""} maxLength={max} onChange={(e) => set(k, e.target.value as never)} className={fieldClass} {...props} />
  );
  const num = (k: NumKey, props: Partial<InputHTMLAttributes<HTMLInputElement>> = {}) => (
    <input
      type="number"
      min={0}
      value={f[k] ?? ""}
      onChange={(e) => set(k, (e.target.value === "" ? (k === "odometer_mi" ? 0 : null) : Number(e.target.value)) as never)}
      className={fieldClass}
      {...props}
    />
  );
  const date = (k: DateKey) => <input type="date" value={f[k] ?? ""} onChange={(e) => set(k, e.target.value || null)} className={fieldClass} />;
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
        await applyPhoto(vehicle.id);
        toast("Vehicle updated");
        router.push(`/vehicles/${vehicle.id}`);
      } else {
        const r = await createVehicleAction({ ...body, status: "in_service" }, driverId || null);
        if (!r.ok) return setError(r.error);
        await applyPhoto(r.data.id);
        toast(`${r.data.code} added`);
        router.push(`/vehicles/${r.data.id}`);
      }
    });
  };

  return (
    <>
      <Topbar
        back={vehicle ? `/vehicles/${vehicle.id}` : "/vehicles"}
        breadcrumb={vehicle ? `Vehicles / ${vehicle.code} / Edit` : "Vehicles / New"}
        title={vehicle ? `Edit ${vehicle.code}` : "Add vehicle"}
        actions={
          <>
            <ButtonLink href={vehicle ? `/vehicles/${vehicle.id}` : "/vehicles"}>Cancel</ButtonLink>
            <Button variant="primary" onClick={save} disabled={pending}>
              <Check size={16} /> {pending ? "Saving…" : vehicle ? "Save changes" : "Add vehicle"}
            </Button>
          </>
        }
      />
      {error && <Notice tone="bad">{error}</Notice>}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-5">
          <FormSection n="01" title="Vehicle" note="What it is and what your team calls it">
            {!vehicle && (
              <Field label="Fleet number">
                {text("code", 20, {
                  placeholder: "Next V-number if empty",
                  className: `${fieldClass} uppercase placeholder:normal-case`,
                })}
              </Field>
            )}
            <Field label="VIN">
              {text("vin", 17, {
                className: `${fieldClass} font-mono uppercase`,
              })}
            </Field>
            <Field label="Year">{num("year", { min: 1980, max: 2100 })}</Field>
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
            <Field label="Engine">{text("engine", 80, { placeholder: "Detroit DD15" })}</Field>
            <Field label="Fuel type">
              <select value={f.fuel_type} onChange={(e) => set("fuel_type", e.target.value as Form["fuel_type"])} className={fieldClass}>
                {Object.entries(FUEL_TYPES).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
          </FormSection>

          <FormSection n="02" title="Registration and specs" note="From the registration card">
            <Field label="Plate">{text("plate", 20, { className: `${fieldClass} uppercase` })}</Field>
            <Field label="Plate state">
              <select value={f.plate_state} onChange={(e) => set("plate_state", e.target.value)} className={fieldClass}>
                <option value="">—</option>
                {US_STATES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </Field>
            <Field label="Registration expires">{date("registration_expires_on")}</Field>
            <Field label="GVWR (lb)">{num("gvwr_lb", { max: 200000 })}</Field>
            <Field label="Odometer (mi)">{num("odometer_mi")}</Field>
            <Field label="Axles">{num("axles", { min: 1, max: 12 })}</Field>
            <Field label="Ownership">
              <select value={f.ownership} onChange={(e) => set("ownership", e.target.value as Form["ownership"])} className={fieldClass}>
                {Object.entries(OWNERSHIP).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="In service since">{date("in_service_on")}</Field>
            <Field label="Fuel (%)">{num("fuel_pct", { max: 100 })}</Field>
            <Field label="Capacity (pallets)">{num("capacity_pallets", { max: 100 })}</Field>
          </FormSection>

          <FormSection n="03" title="Assignment and maintenance" note="Where it lives and when it gets serviced">
            <Field label="Home terminal">
              <select value={f.home_base} onChange={(e) => set("home_base", e.target.value)} className={fieldClass}>
                <option value="">—</option>
                {terminalOptions.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </Field>
            <Field label="Assigned driver">
              <select value={driverId} onChange={(e) => setDriverId(e.target.value)} className={fieldClass}>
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
              <textarea rows={3} maxLength={2000} value={f.notes} onChange={(e) => set("notes", e.target.value)} className={`${fieldClass} h-auto py-2`} />
            </Field>
          </FormSection>
        </div>

        <aside className="flex flex-col gap-5 self-start">
          <section className="flex flex-col gap-3 rounded-3xl bg-panel p-4">
            <div className={clsx("relative h-[150px] overflow-hidden rounded-2xl bg-[linear-gradient(180deg,#f3f2f7_0%,#e4e3ea_100%)]", !photo && !savedPhoto && "px-6 pt-5")}>
              {photo ? (
                // eslint-disable-next-line @next/next/no-img-element -- a local preview of the picked file
                <img src={photo.url} alt="New photo preview" className="absolute inset-0 h-full w-full object-cover" />
              ) : savedPhoto && vehicle ? (
                <VehiclePhoto id={vehicle.id} version={vehicle.photo_version} label={vehicle.code} className="absolute inset-0 h-full w-full object-cover" />
              ) : (
                <TruckArt equipment={f.kind} />
              )}
              <span className="absolute top-2.5 left-2.5">
                <DotPill tone={status.tone} className="bg-white/90">
                  {status.label}
                </DotPill>
              </span>
            </div>
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1 leading-tight">
                <p className="text-[15px] font-medium uppercase">{vehicle?.code ?? (f.code || "New vehicle")}</p>
                <p className="mt-0.5 truncate text-[11px] tracking-[0.04em] text-muted uppercase">{[f.year, f.make, f.model].filter(Boolean).join(" ") || "—"}</p>
              </div>
              <span className="text-[12px] text-muted">Preview</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
              <input
                ref={photoInput}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) pickPhoto(file);
                }}
              />
              <button
                type="button"
                onClick={() => photoInput.current?.click()}
                className="flex h-8 items-center gap-1.5 rounded-full border border-line-strong bg-white px-3 text-[12px] font-medium hover:bg-panel"
              >
                <Camera size={14} /> {photo || savedPhoto ? "Replace photo" : "Upload photo"}
              </button>
              {(photo || savedPhoto) && (
                <button
                  type="button"
                  onClick={() => {
                    setPhoto(null);
                    if (vehicle?.has_photo) setDropPhoto(true);
                  }}
                  className="flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[12px] text-muted hover:bg-white hover:text-bad"
                >
                  <Trash2 size={13} /> Remove
                </button>
              )}
              <span className="w-full text-[11px] text-faint">
                {photo ? `${photo.file.name} · saved with the vehicle` : dropPhoto ? "The photo is removed when you save" : "JPEG, PNG or WebP, up to 8 MB"}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[f.kind, FUEL_TYPES[f.fuel_type], f.home_base, driver?.name].filter(Boolean).map((t) => (
                <span key={t} className="rounded-full bg-white px-2.5 py-1 text-[12px] font-medium text-ink-2">
                  {t}
                </span>
              ))}
            </div>
            <dl className="rounded-2xl bg-white px-3 text-[12px]">
              {[
                ["Plate", f.plate ? `${f.plate.toUpperCase()}${f.plate_state ? ` · ${f.plate_state}` : ""}` : "—"],
                ["Odometer", f.odometer_mi ? `${f.odometer_mi.toLocaleString("en-US")} mi` : "—"],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 border-b border-line py-2">
                  <dt className="text-muted">{k}</dt>
                  <dd className="truncate">{v}</dd>
                </div>
              ))}
              <div className="flex justify-between gap-3 py-2">
                <dt className="text-muted">Service</dt>
                <dd className={clsx("truncate", URGENCY_CLASS[urgency.tone])}>{urgency.text}</dd>
              </div>
            </dl>
          </section>

          <section className="rounded-3xl bg-panel p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-medium">Ready for dispatch</h2>
              <Pill tone={ready ? "ok" : "warn"}>{ready ? "Ready" : `${checklist.filter((c) => !c.ok).length} to do`}</Pill>
            </div>
            <ul className="mt-3 flex flex-col rounded-2xl bg-white px-3 text-[13px]">
              {checklist.map((c) => (
                <li key={c.label} className="flex items-start gap-2.5 border-b border-line py-2.5 last:border-0">
                  {c.ok ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-ok" /> : <Circle size={16} className="mt-0.5 shrink-0 text-faint" />}
                  <span className="leading-tight">
                    <span className="block">{c.label}</span>
                    <span className={clsx("text-[12px]", c.ok ? "text-muted" : "text-warn")}>{c.note}</span>
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-[12px] text-muted">For information only: it doesn&apos;t block saving or dispatch.</p>
          </section>
        </aside>
      </div>
    </>
  );
}
