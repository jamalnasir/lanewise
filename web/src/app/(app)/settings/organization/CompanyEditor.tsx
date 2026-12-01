"use client";

import clsx from "clsx";
import { Building2, Clock3, MessageSquareText, Plus, Upload, X } from "lucide-react";
import { useRef, useState, useTransition, type ReactNode } from "react";

import { Field, inputClass } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button, CompanyMark } from "@/components/ui";
import type { Company, CompanyProfileIn } from "@/lib/api";

import { removeLogoAction, saveCompanyAction, uploadLogoAction } from "../actions";

const ZONES = [
  "America/Los_Angeles",
  "America/Denver",
  "America/Phoenix",
  "America/Chicago",
  "America/New_York",
  "America/Anchorage",
  "Pacific/Honolulu",
  "America/Toronto",
  "America/Mexico_City",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Dubai",
  "Asia/Karachi",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Australia/Sydney",
  "UTC",
];
const DAYS = [
  ["mon", "Mon"],
  ["tue", "Tue"],
  ["wed", "Wed"],
  ["thu", "Thu"],
  ["fri", "Fri"],
  ["sat", "Sat"],
  ["sun", "Sun"],
] as const;
const CURRENCIES = ["USD", "CAD", "MXN", "EUR", "GBP", "AED", "PKR", "INR", "AUD"];

type Day = (typeof DAYS)[number][0];

function Section({ title, subtitle, icon, children, action }: { title: string; subtitle?: string; icon?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="rounded-3xl bg-panel p-6">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <p className="flex items-center gap-2 text-[16px] font-medium">
            {icon}
            {title}
          </p>
          {subtitle && <p className="mt-0.5 text-[13px] text-muted">{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Segmented<T extends string>({ value, options, onChange, disabled, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; disabled?: boolean; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex h-12 rounded-xl bg-white p-1 text-[14px]">
      {options.map(([v, l]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          disabled={disabled}
          onClick={() => onChange(v)}
          className={clsx("flex-1 rounded-lg", value === v ? "bg-ink font-medium text-white" : "text-ink-2 hover:bg-panel")}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

function hour12(hm: string) {
  const [h, m] = hm.split(":").map(Number);
  const suffix = (h ?? 0) >= 12 ? "PM" : "AM";
  const hh = (h ?? 0) % 12 || 12;
  return m ? `${hh}:${String(m).padStart(2, "0")} ${suffix}` : `${hh} ${suffix}`;
}

export function CompanyEditor({ company, canEdit, aside }: { company: Company; canEdit: boolean; aside: ReactNode }) {
  const initial: CompanyProfileIn = {
    legal_name: company.legal_name,
    tagline: company.tagline,
    founded_year: company.founded_year,
    usdot_number: company.usdot_number,
    mc_number: company.mc_number,
    headquarters: company.headquarters,
    phone: company.phone,
    website: company.website,
    time_zone: company.time_zone,
    distance_unit: company.distance_unit,
    weight_unit: company.weight_unit,
    temperature_unit: company.temperature_unit,
    currency: company.currency,
    week_start: company.week_start,
    operating_days: company.operating_days,
    opens_at: company.opens_at,
    closes_at: company.closes_at,
    service_area: company.service_area,
    sender_name: company.sender_name,
    reply_to: company.reply_to,
    sms_number: company.sms_number,
    include_tracking_link: company.include_tracking_link,
  };
  const [p, setP] = useState(initial);
  const [area, setArea] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, start] = useTransition();
  const [uploading, startUpload] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const dirty = JSON.stringify(p) !== JSON.stringify(initial);
  const set = <K extends keyof CompanyProfileIn>(k: K, v: CompanyProfileIn[K]) => {
    setP((s) => ({ ...s, [k]: v }));
    setError(null);
  };
  const text = (k: keyof CompanyProfileIn, props: { placeholder?: string; maxLength?: number; inputMode?: "numeric" | "tel" | "email" | "url" } = {}) => (
    <input value={String(p[k] ?? "")} disabled={!canEdit} onChange={(e) => set(k, e.target.value as never)} className={inputClass} {...props} />
  );
  const days = (p.operating_days ?? []) as Day[];
  const sender = p.sender_name || company.name;
  const zones = ZONES.includes(p.time_zone ?? "") ? ZONES : [p.time_zone ?? "UTC", ...ZONES];

  const save = () =>
    start(async () => {
      const r = await saveCompanyAction({ ...p, founded_year: p.founded_year ? Number(p.founded_year) : null });
      if (r.ok) toast(r.message ?? "Saved");
      else setError(r.error);
    });

  const addArea = () => {
    const v = area.trim();
    if (v && !(p.service_area ?? []).some((a) => a.toLowerCase() === v.toLowerCase())) set("service_area", [...(p.service_area ?? []), v]);
    setArea("");
  };

  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_380px] gap-5">
        <div className="min-w-0 space-y-5">
          <Section title="Company details" subtitle="Shown on documents, invoices and customer messages." icon={<Building2 size={17} className="text-brand" />}>
            <div className="mb-5 flex items-center gap-4 rounded-2xl bg-white p-4 shadow-card">
              {company.has_logo ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`/api/company/logo?v=${company.logo_version}`} alt={`${company.name} logo`} className="h-14 w-14 rounded-xl object-contain" />
              ) : (
                <CompanyMark name={company.name} size={56} />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-[17px] font-medium">{company.name}</p>
                <p className="truncate text-[13.5px] text-muted">{p.tagline || "Add a one-line description below"}</p>
              </div>
              {canEdit && (
                <div className="flex shrink-0 items-center gap-1">
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const form = new FormData();
                      form.set("file", file);
                      startUpload(async () => {
                        const r = await uploadLogoAction(form);
                        toast(r.ok ? (r.message ?? "Logo updated") : "Couldn't upload the logo", r.ok ? undefined : r.error);
                      });
                      e.target.value = "";
                    }}
                  />
                  <Button size="sm" onClick={() => fileRef.current?.click()} disabled={uploading}>
                    <Upload size={14} /> {uploading ? "Uploading…" : company.has_logo ? "Change logo" : "Upload logo"}
                  </Button>
                  {company.has_logo && (
                    <button
                      type="button"
                      onClick={() =>
                        startUpload(async () => {
                          const r = await removeLogoAction();
                          toast(r.ok ? (r.message ?? "Removed") : "Couldn't remove it", r.ok ? undefined : r.error);
                        })
                      }
                      className="rounded-full px-2.5 py-2 text-[13px] text-muted hover:text-bad"
                    >
                      Remove
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Legal name">{text("legal_name", { maxLength: 200, placeholder: `${company.name}, Inc.` })}</Field>
              <Field label="One-line description">{text("tagline", { maxLength: 200, placeholder: "Regional carrier · Oakland, California" })}</Field>
              <Field label="USDOT number">{text("usdot_number", { maxLength: 10, inputMode: "numeric" })}</Field>
              <Field label="MC number">{text("mc_number", { maxLength: 20, placeholder: "MC-1120458" })}</Field>
              <Field label="Headquarters">{text("headquarters", { maxLength: 300 })}</Field>
              <Field label="Operating since">
                <input
                  value={p.founded_year ?? ""}
                  disabled={!canEdit}
                  inputMode="numeric"
                  maxLength={4}
                  onChange={(e) => set("founded_year", e.target.value ? Number(e.target.value.replace(/\D/g, "")) || null : null)}
                  className={inputClass}
                  placeholder="2011"
                />
              </Field>
              <Field label="Main phone">{text("phone", { maxLength: 40, inputMode: "tel" })}</Field>
              <Field label="Website">{text("website", { maxLength: 200, inputMode: "url", placeholder: "example.com" })}</Field>
            </div>
          </Section>

          <Section title="Operating defaults" subtitle="Used for the operations brief, quiet hours and reports." icon={<Clock3 size={17} className="text-brand" />}>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Company time zone">
                <select value={p.time_zone} disabled={!canEdit} onChange={(e) => set("time_zone", e.target.value)} className={inputClass}>
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {z.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Currency">
                <select value={p.currency} disabled={!canEdit} onChange={(e) => set("currency", e.target.value)} className={inputClass}>
                  {(CURRENCIES.includes(p.currency ?? "") ? CURRENCIES : [p.currency ?? "USD", ...CURRENCIES]).map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </Field>
              <Field label="Distance and weight">
                <Segmented
                  label="Distance and weight"
                  disabled={!canEdit}
                  value={p.distance_unit === "km" ? "metric" : "imperial"}
                  options={[
                    ["imperial", "mi · lb"],
                    ["metric", "km · kg"],
                  ]}
                  onChange={(v) => setP((s) => ({ ...s, distance_unit: v === "metric" ? "km" : "mi", weight_unit: v === "metric" ? "kg" : "lb" }))}
                />
              </Field>
              <Field label="Temperature">
                <Segmented
                  label="Temperature"
                  disabled={!canEdit}
                  value={p.temperature_unit ?? "F"}
                  options={[
                    ["F", "Fahrenheit"],
                    ["C", "Celsius"],
                  ]}
                  onChange={(v) => set("temperature_unit", v)}
                />
              </Field>
              <Field label="Week starts on">
                <Segmented
                  label="Week starts on"
                  disabled={!canEdit}
                  value={p.week_start ?? "monday"}
                  options={[
                    ["monday", "Monday"],
                    ["sunday", "Sunday"],
                  ]}
                  onChange={(v) => set("week_start", v)}
                />
              </Field>
              <Field label="Operating hours">
                <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                  <input type="time" value={p.opens_at} disabled={!canEdit} onChange={(e) => set("opens_at", e.target.value)} className={inputClass} aria-label="Opens at" />
                  <span className="text-muted">to</span>
                  <input type="time" value={p.closes_at} disabled={!canEdit} onChange={(e) => set("closes_at", e.target.value)} className={inputClass} aria-label="Closes at" />
                </div>
              </Field>
            </div>
            <p className="mt-4 mb-2 text-[13.5px] font-medium text-ink-2">Operating days</p>
            <div className="flex flex-wrap gap-2">
              {DAYS.map(([d, l]) => (
                <button
                  key={d}
                  type="button"
                  disabled={!canEdit}
                  aria-pressed={days.includes(d)}
                  onClick={() => set("operating_days", days.includes(d) ? days.filter((x) => x !== d) : DAYS.map(([x]) => x).filter((x) => x === d || days.includes(x)))}
                  className={clsx("h-10 w-14 rounded-xl text-[14px]", days.includes(d) ? "bg-ink font-medium text-white" : "bg-white text-muted hover:text-ink")}
                >
                  {l}
                </button>
              ))}
              <span className="ml-2 self-center text-[13px] text-muted">
                {days.length ? `${hour12(p.opens_at ?? "05:00")} to ${hour12(p.closes_at ?? "21:00")}` : "Closed every day"}
              </span>
            </div>
          </Section>

          <Section title="Customer-facing identity" subtitle="How you appear in ETA emails, SMS and portals." icon={<MessageSquareText size={17} className="text-brand" />}>
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <Field label="Sender name" hint={`Defaults to ${company.name}. Used on customer emails and agent drafts.`}>
                  {text("sender_name", { maxLength: 120, placeholder: `${company.name} Dispatch` })}
                </Field>
                <Field label="Reply-to address" hint="Customer replies go here instead of a no-reply address.">
                  {text("reply_to", { maxLength: 254, inputMode: "email", placeholder: "dispatch@yourcompany.com" })}
                </Field>
                <Field label="SMS number" hint="Shown in messages. Sending SMS needs an SMS provider, which isn't connected yet.">
                  {text("sms_number", { maxLength: 40, inputMode: "tel" })}
                </Field>
                <label className="flex items-start gap-3 self-end rounded-xl bg-white p-3.5 text-[14.5px]">
                  <input type="checkbox" checked={p.include_tracking_link} disabled={!canEdit} onChange={(e) => set("include_tracking_link", e.target.checked)} className="mt-1 h-4 w-4 accent-[#5b3cf2]" />
                  <span>
                    Include the live tracking link
                    <span className="block text-[13px] text-muted">Customers can follow the shipment until delivery.</span>
                  </span>
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-2xl bg-white p-4">
                  <p className="eyebrow">Email preview</p>
                  <p className="mt-2 text-[13px] text-muted">
                    From <span className="font-medium text-ink">{sender}</span>
                  </p>
                  {p.reply_to && <p className="text-[13px] text-muted">Reply to {p.reply_to}</p>}
                  <p className="mt-2 text-[14px] font-medium">Your delivery is on its way</p>
                </div>
                <div className="rounded-2xl bg-white p-4">
                  <p className="eyebrow">SMS preview</p>
                  <p className="mt-2 rounded-2xl rounded-bl-md bg-panel px-3.5 py-2.5 text-[13.5px] leading-snug">
                    {sender}: Your delivery arrives at 12:40 PM, inside your 12:00 to 2:00 window.
                    {p.include_tracking_link && " Track live: lnws.link/49120"}
                  </p>
                </div>
              </div>
            </div>
          </Section>
        </div>

        <div className="space-y-5">
          {aside}
          <Section title={`Service area · ${(p.service_area ?? []).length}`} subtitle="Counties, metros or regions you serve.">
            <div className="flex flex-wrap gap-2">
              {(p.service_area ?? []).map((a) => (
                <span key={a} className="inline-flex items-center gap-1 rounded-full bg-white py-1.5 pr-1.5 pl-3 text-[13.5px]">
                  {a}
                  {canEdit && (
                    <button type="button" onClick={() => set("service_area", (p.service_area ?? []).filter((x) => x !== a))} className="rounded-full p-0.5 text-muted hover:bg-panel hover:text-bad" aria-label={`Remove ${a}`}>
                      <X size={13} />
                    </button>
                  )}
                </span>
              ))}
              {(p.service_area ?? []).length === 0 && <span className="text-[13.5px] text-muted">None added yet.</span>}
            </div>
            {canEdit && (
              <div className="mt-3 flex gap-2">
                <input
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addArea();
                    }
                  }}
                  maxLength={80}
                  placeholder="Alameda County"
                  className={clsx(inputClass, "h-10 text-[14px]")}
                  aria-label="Add an area"
                />
                <Button size="sm" type="button" onClick={addArea} disabled={!area.trim()}>
                  <Plus size={14} /> Add
                </Button>
              </div>
            )}
          </Section>
        </div>
      </div>

      {canEdit && (
        <div className="sticky bottom-4 z-10 mt-5 flex items-center justify-end gap-3">
          {error && (
            <span role="alert" className="rounded-full bg-white px-4 py-2 text-[14px] text-bad shadow-card">
              {error}
            </span>
          )}
          {dirty && <span className="rounded-full bg-white px-4 py-2 text-[13.5px] text-muted shadow-card">Unsaved changes</span>}
          <Button variant="primary" onClick={save} disabled={!dirty || saving}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      )}
    </>
  );
}
