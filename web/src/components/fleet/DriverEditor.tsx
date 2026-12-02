"use client";

import clsx from "clsx";
import { AlertTriangle, Check, CheckCircle2, Circle, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Notice } from "@/components/forms";
import { Topbar } from "@/components/shell/Topbar";
import { toast } from "@/components/shell/Toaster";
import { Avatar, Button, ButtonLink, Panel, Pill } from "@/components/ui";
import type { Driver, DriverIn } from "@/lib/api";
import { DRIVER_TYPES, ENDORSEMENTS, HOS_RULES, LICENCE_CLASSES, PREFERRED_CONTACT, US_STATES } from "@/lib/fleet";

import { createDriverAction, updateDriverAction } from "@/app/(app)/drivers/actions";

import { fieldClass, FormField as Field, FormSection } from "./FleetUI";

type VehicleOption = { id: string; code: string; kind: string };
type Form = Omit<DriverIn, "duty_status">;

const CHECKS: [string, string][] = [
  ["cdl_verified", "CDL valid on the state record"],
  ["medical_card", "Medical card on file"],
  ["mvr", "Driving record (MVR) reviewed"],
  ["drug_test", "Pre-employment drug test"],
  ["clearinghouse", "Clearinghouse query"],
  ["tsa", "TSA threat assessment"],
];

function initial(d?: Driver): Form {
  return {
    name: d?.name ?? "",
    phone: d?.phone ?? "",
    email: d?.email ?? "",
    home_base: d?.home_base ?? "",
    license_class: d?.license_class ?? "CDL-A",
    license_expires_on: d?.license_expires_on ?? null,
    medical_expires_on: d?.medical_expires_on ?? null,
    hired_on: d?.hired_on ?? null,
    vehicle_id: d?.vehicle?.id ?? null,
    notes: d?.notes ?? "",
    date_of_birth: d?.date_of_birth ?? null,
    preferred_contact: d?.preferred_contact ?? "sms",
    languages: d?.languages ?? "",
    cdl_number: d?.cdl_number ?? "",
    cdl_state: d?.cdl_state ?? "",
    endorsements: d?.endorsements ?? [],
    restrictions: d?.restrictions ?? "",
    years_driving: d?.years_driving ?? null,
    driver_type: d?.driver_type ?? "company",
    pay_rate: d?.pay_rate ?? "",
    hos_rule: d?.hos_rule ?? "us_70_8",
    fuel_card: d?.fuel_card ?? "",
    team: d?.team ?? "solo",
    skip_onboarding: false,
  };
}

export function DriverEditor({ driver, vehicles, terminals }: { driver?: Driver; vehicles: VehicleOption[]; terminals: string[] }) {
  const router = useRouter();
  const [f, setF] = useState<Form>(() => initial(driver));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((s) => ({ ...s, [k]: v }));
  const text = (k: keyof Form, max: number, props: Partial<React.InputHTMLAttributes<HTMLInputElement>> = {}) => (
    <input value={(f[k] as string | null) ?? ""} maxLength={max} onChange={(e) => set(k, e.target.value as never)} className={fieldClass} {...props} />
  );
  const date = (k: "date_of_birth" | "license_expires_on" | "medical_expires_on" | "hired_on") => (
    <input type="date" value={f[k] ?? ""} onChange={(e) => set(k, e.target.value || null)} className={fieldClass} />
  );
  const hazmat = (f.endorsements ?? []).includes("hazmat");
  const checks = CHECKS.filter(([k]) => k !== "tsa" || hazmat);
  const terminalOptions = f.home_base && !terminals.includes(f.home_base) ? [...terminals, f.home_base] : terminals;
  const vehicle = vehicles.find((v) => v.id === f.vehicle_id);

  const save = () => {
    if (!f.name?.trim()) return setError("Enter the driver's name.");
    setError(null);
    start(async () => {
      if (driver) {
        const { skip_onboarding: _skip, ...patch } = f;
        void _skip;
        const r = await updateDriverAction(driver.id, patch);
        if (!r.ok) return setError(r.error);
        toast("Driver updated");
        router.push(`/drivers/${driver.id}`);
      } else {
        const r = await createDriverAction({ ...f, duty_status: "on_duty" });
        if (!r.ok) return setError(r.error);
        toast(`${f.name} added`, f.skip_onboarding ? "On the roster now." : "Finish the onboarding checks to put them on the dispatch board.");
        router.push(`/drivers/${r.data.id}`);
      }
    });
  };

  return (
    <>
      <Topbar
        back={driver ? `/drivers/${driver.id}` : "/drivers"}
        breadcrumb={driver ? `Drivers / ${driver.code} / Edit` : "Drivers / New"}
        title={driver ? `Edit ${driver.name}` : "Add driver"}
        actions={
          <>
            <ButtonLink href={driver ? `/drivers/${driver.id}` : "/drivers"}>Cancel</ButtonLink>
            <Button variant="primary" onClick={save} disabled={pending}>
              <Check size={16} /> {pending ? "Saving…" : driver ? "Save changes" : "Add driver"}
            </Button>
          </>
        }
      />
      {error && <Notice tone="bad">{error}</Notice>}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-5">
          <FormSection n="01" title="Identity and contact" note="How dispatch and the driver app reach them">
            <Field label="Full name" className="sm:col-span-2">
              {text("name", 120, { required: true, autoFocus: !driver })}
            </Field>
            <Field label="Date of birth">{date("date_of_birth")}</Field>
            <Field label="Mobile">{text("phone", 30, { type: "tel", placeholder: "(510) 555-0142" })}</Field>
            <Field label="Email">{text("email", 254, { type: "email" })}</Field>
            <Field label="Preferred contact">
              <select value={f.preferred_contact} onChange={(e) => set("preferred_contact", e.target.value as Form["preferred_contact"])} className={fieldClass}>
                {Object.entries(PREFERRED_CONTACT).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Languages" className="sm:col-span-2">
              {text("languages", 120, { placeholder: "English, Spanish" })}
            </Field>
          </FormSection>

          <FormSection
            n="02"
            title="Licence and medical card"
            note="Checked against the state record before they can drive"
            aside={
              hazmat ? (
                <span className="flex h-6 items-center gap-1.5 rounded-md bg-warn-bg px-2 text-[12px] font-medium text-warn">
                  <AlertTriangle size={13} /> Hazmat needs a TSA letter
                </span>
              ) : undefined
            }
          >
            <Field label="CDL number">{text("cdl_number", 30)}</Field>
            <Field label="Issuing state">
              <select value={f.cdl_state} onChange={(e) => set("cdl_state", e.target.value)} className={fieldClass}>
                <option value="">—</option>
                {US_STATES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </Field>
            <Field label="Class">
              <select value={f.license_class} onChange={(e) => set("license_class", e.target.value)} className={fieldClass}>
                {[...LICENCE_CLASSES, ""].map((c) => (
                  <option key={c} value={c}>
                    {c || "Other / none"}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="CDL expires">{date("license_expires_on")}</Field>
            <div className="col-span-full">
              <span className="mb-1.5 block text-[12px] font-medium text-ink-2">Endorsements</span>
              <div className="flex flex-wrap gap-2">
                {Object.entries(ENDORSEMENTS).map(([k, l]) => {
                  const on = (f.endorsements ?? []).includes(k as never);
                  return (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={on}
                      onClick={() => set("endorsements", (on ? (f.endorsements ?? []).filter((x) => x !== k) : [...(f.endorsements ?? []), k]) as Form["endorsements"])}
                      className={clsx("flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium", on ? "border-ink bg-ink text-white" : "border-line-strong bg-white text-ink-2 hover:bg-panel")}
                    >
                      {on && <Check size={13} strokeWidth={2.5} />}
                      {l}
                    </button>
                  );
                })}
              </div>
            </div>
            <Field label="Restrictions">{text("restrictions", 120, { placeholder: "e.g. Corrective lenses" })}</Field>
            <Field label="Medical card expires">{date("medical_expires_on")}</Field>
            <Field label="Years driving">
              <input type="number" min={0} max={70} value={f.years_driving ?? ""} onChange={(e) => set("years_driving", e.target.value === "" ? null : Number(e.target.value))} className={fieldClass} />
            </Field>
          </FormSection>

          <FormSection n="03" title="Assignment and pay" note="Where they start and how they are paid">
            <Field label="Home terminal">
              <select value={f.home_base} onChange={(e) => set("home_base", e.target.value)} className={fieldClass}>
                <option value="">—</option>
                {terminalOptions.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </Field>
            <Field label="Driver type">
              <select value={f.driver_type} onChange={(e) => set("driver_type", e.target.value as Form["driver_type"])} className={fieldClass}>
                {Object.entries(DRIVER_TYPES).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={driver ? "Hired" : "Start date"}>{date("hired_on")}</Field>
            <Field label="Pay rate">{text("pay_rate", 60, { placeholder: "$0.58 per mile" })}</Field>
            <Field label="Usual vehicle">
              <select value={f.vehicle_id ?? ""} onChange={(e) => set("vehicle_id", e.target.value || null)} className={fieldClass}>
                <option value="">Assign later</option>
                {vehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.code}
                    {v.kind ? ` · ${v.kind}` : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Hours of service">
              <select value={f.hos_rule} onChange={(e) => set("hos_rule", e.target.value as Form["hos_rule"])} className={fieldClass}>
                {Object.entries(HOS_RULES).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Fuel card">{text("fuel_card", 40, { placeholder: "Last 4 digits or card ID" })}</Field>
            <Field label="Team">
              <select value={f.team} onChange={(e) => set("team", e.target.value as Form["team"])} className={fieldClass}>
                <option value="solo">Solo</option>
                <option value="team">Team driving</option>
              </select>
            </Field>
            <Field label="Notes" className="col-span-full">
              <textarea rows={3} maxLength={2000} value={f.notes ?? ""} onChange={(e) => set("notes", e.target.value)} className={`${fieldClass} h-auto py-2`} />
            </Field>
          </FormSection>
        </div>

        <aside className="flex flex-col gap-5 self-start">
          <Panel className="p-5">
            <div className="flex items-center gap-3">
              <Avatar name={f.name || "New driver"} size={44} />
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate text-[14px] font-medium">{f.name || "New driver"}</p>
                <p className="truncate text-[11px] tracking-[0.04em] text-muted uppercase">
                  {driver?.code ?? "Code on save"}
                  {f.home_base ? ` · ${f.home_base}` : ""}
                </p>
              </div>
              {!driver && <Pill tone={f.skip_onboarding ? "ok" : "warn"}>{f.skip_onboarding ? "On roster" : "Onboarding"}</Pill>}
            </div>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {[f.license_class, DRIVER_TYPES[f.driver_type ?? "company"], ...(f.endorsements ?? []).map((e) => ENDORSEMENTS[e]), f.team === "team" ? "Team" : null, vehicle?.code]
                .filter(Boolean)
                .map((t) => (
                  <span key={t} className="rounded-full bg-white px-2.5 py-1 text-[12px] font-medium text-ink-2">
                    {t}
                  </span>
                ))}
            </div>
          </Panel>

          {driver ? (
            <Panel className="p-5 text-[12.5px] text-muted">Onboarding checks and documents are managed on the driver&apos;s page.</Panel>
          ) : (
            <section className="rounded-3xl bg-brand-50 p-4">
              <div className="flex items-center gap-2">
                <ShieldCheck size={18} className="text-brand" />
                <p className="flex-1 text-[11px] font-medium tracking-[0.055em] text-brand uppercase">Onboarding checks</p>
                <span className="text-[12px] text-muted">0 of {checks.length} done</span>
              </div>
              <ul className="mt-3 flex flex-col rounded-2xl bg-white px-3 text-[13px]">
                {checks.map(([k, label]) => (
                  <li key={k} className={clsx("flex items-center gap-2.5 border-b border-line py-2.5 last:border-0", f.skip_onboarding && "text-muted line-through")}>
                    <Circle size={15} className="shrink-0 text-faint" /> {label}
                  </li>
                ))}
              </ul>
              <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-2xl bg-white p-3.5 text-[13px]">
                <input type="checkbox" checked={!!f.skip_onboarding} onChange={(e) => set("skip_onboarding", e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand" />
                <span>
                  <span className="block font-medium">Already onboarded</span>
                  <span className="text-[12px] text-muted">Skip the checks and put this driver on the roster now, for drivers who passed them before joining Lanewise.</span>
                </span>
              </label>
              <p className="mt-4 flex gap-2 text-[12px] text-muted">
                {f.skip_onboarding ? <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-ok" /> : <ShieldCheck size={15} className="mt-0.5 shrink-0" />}
                {f.skip_onboarding ? "The driver can be assigned loads straight away." : "The driver stays off dispatch until every check is done. You tick them off on the driver's page."}
              </p>
            </section>
          )}
        </aside>
      </div>
    </>
  );
}
