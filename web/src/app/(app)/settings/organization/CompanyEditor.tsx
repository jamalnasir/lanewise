"use client";

import clsx from "clsx";
import { Check, Plus, Truck, Upload, X } from "lucide-react";
import { useRef, useState, useTransition, type ReactNode } from "react";

import { SettingsActions } from "@/components/settings/SettingsTopbar";
import { DefRow, inlineInput, inlineSelect, MiniSegmented, SettingsCard, Switch } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";
import type { Company, CompanyProfileIn } from "@/lib/api";

import { LocationsPanel } from "./LocationsPanel";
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

function hour12(hm: string) {
  const [h, m] = hm.split(":").map(Number);
  const suffix = (h ?? 0) >= 12 ? "PM" : "AM";
  const hh = (h ?? 0) % 12 || 12;
  return m ? `${hh}:${String(m).padStart(2, "0")} ${suffix}` : `${hh} ${suffix}`;
}

export function CompanyEditor({ company, canEdit, nameRow, aside }: { company: Company; canEdit: boolean; nameRow: ReactNode; aside: ReactNode }) {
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
    brand_color: company.brand_color,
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
    <input value={String(p[k] ?? "")} disabled={!canEdit} onChange={(e) => set(k, e.target.value as never)} className={clsx(inlineInput, "max-w-[340px]")} {...props} />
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

  const zoneLabel = (z: string) => z.replace(/_/g, " ");
  const areas = p.service_area ?? [];

  return (
    <>
      {canEdit && (
        <SettingsActions>
          {error && (
            <span role="alert" className="max-w-[320px] truncate text-[12.5px] text-bad" title={error}>
              {error}
            </span>
          )}
          {dirty && !error && <span className="text-[12.5px] text-muted">Unsaved changes</span>}
          <Button variant="primary" className="h-10" onClick={save} disabled={!dirty || saving}>
            <Check size={16} /> {saving ? "Saving…" : "Save changes"}
          </Button>
        </SettingsActions>
      )}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0 space-y-5">
          <SettingsCard>
            <div className="flex items-center gap-4">
              {company.has_logo ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`/api/company/logo?v=${company.logo_version}`} alt={`${company.name} logo`} className="h-14 w-14 rounded-2xl bg-white object-contain" />
              ) : (
                <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-ink text-white" aria-hidden>
                  <Truck size={24} />
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-medium">{company.name}</p>
                <p className="truncate text-[12px] text-muted">
                  {[p.tagline || null, p.founded_year ? `since ${p.founded_year}` : null].filter(Boolean).join(" · ") || "Add a one-line description below"}
                </p>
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
                  {company.has_logo && (
                    <button
                      type="button"
                      onClick={() =>
                        startUpload(async () => {
                          const r = await removeLogoAction();
                          toast(r.ok ? (r.message ?? "Removed") : "Couldn't remove it", r.ok ? undefined : r.error);
                        })
                      }
                      className="rounded-full px-2.5 py-2 text-[12px] text-muted hover:text-bad"
                    >
                      Remove
                    </button>
                  )}
                  <Button size="sm" className="h-8 px-3.5 text-[12px]" onClick={() => fileRef.current?.click()} disabled={uploading}>
                    <Upload size={13} /> {uploading ? "Uploading…" : company.has_logo ? "Change logo" : "Upload logo"}
                  </Button>
                </div>
              )}
            </div>
            <div>
              {nameRow}
              <DefRow label="Legal name">{text("legal_name", { maxLength: 200, placeholder: `${company.name}, Inc.` })}</DefRow>
              <DefRow label="One-line description">{text("tagline", { maxLength: 200, placeholder: "Regional carrier · Oakland, California" })}</DefRow>
              <DefRow label="USDOT number">{text("usdot_number", { maxLength: 10, inputMode: "numeric" })}</DefRow>
              <DefRow label="MC number">{text("mc_number", { maxLength: 20, placeholder: "MC-1120458" })}</DefRow>
              <DefRow label="Headquarters">{text("headquarters", { maxLength: 300 })}</DefRow>
              <DefRow label="Operating since">
                <input
                  value={p.founded_year ?? ""}
                  disabled={!canEdit}
                  inputMode="numeric"
                  maxLength={4}
                  aria-label="Operating since"
                  onChange={(e) => set("founded_year", e.target.value ? Number(e.target.value.replace(/\D/g, "")) || null : null)}
                  className={clsx(inlineInput, "max-w-[340px]")}
                  placeholder="2011"
                />
              </DefRow>
              <DefRow label="Main phone">{text("phone", { maxLength: 40, inputMode: "tel" })}</DefRow>
              <DefRow label="Website">{text("website", { maxLength: 200, inputMode: "url", placeholder: "example.com" })}</DefRow>
            </div>
          </SettingsCard>

          <LocationsPanel locations={company.locations} canEdit={canEdit}>
            <div className="border-t border-line pt-3">
              <p className="eyebrow mb-2.5">
                Service area · {areas.length} {areas.length === 1 ? "area" : "areas"}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {areas.map((a) => (
                  <span key={a} className="inline-flex h-7 items-center gap-1 rounded-full border border-line-strong bg-white pr-1.5 pl-3 text-[12px]">
                    {a}
                    {canEdit && (
                      <button type="button" onClick={() => set("service_area", areas.filter((x) => x !== a))} className="rounded-full p-0.5 text-muted hover:bg-panel hover:text-bad" aria-label={`Remove ${a}`}>
                        <X size={12} />
                      </button>
                    )}
                  </span>
                ))}
                {areas.length === 0 && !canEdit && <span className="text-[12px] text-muted">None added yet.</span>}
                {canEdit && (
                  <span className="inline-flex h-7 items-center rounded-full border border-dashed border-line-strong bg-white/60 pr-1 pl-3 focus-within:border-brand">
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
                      placeholder="Add a county or region"
                      className="w-[150px] bg-transparent text-[12px] outline-none placeholder:text-faint"
                      aria-label="Add an area"
                    />
                    <button type="button" onClick={addArea} disabled={!area.trim()} className="rounded-full p-1 text-brand disabled:text-faint" aria-label="Add area">
                      <Plus size={13} />
                    </button>
                  </span>
                )}
              </div>
            </div>
          </LocationsPanel>
        </div>

        <div className="min-w-0 space-y-5">
          <SettingsCard title="Operating defaults" subtitle="Used for the operations brief, quiet hours and reports">
            <div>
              <DefRow label="Time zone">
                <select value={p.time_zone} disabled={!canEdit} onChange={(e) => set("time_zone", e.target.value)} className={inlineSelect} aria-label="Company time zone">
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {zoneLabel(z)}
                    </option>
                  ))}
                </select>
              </DefRow>
              <DefRow label="Distance and weight">
                <MiniSegmented
                  label="Distance and weight"
                  disabled={!canEdit}
                  value={p.distance_unit === "km" ? "metric" : "imperial"}
                  options={[
                    ["imperial", "Miles · pounds"],
                    ["metric", "km · kg"],
                  ]}
                  onChange={(v) => setP((s) => ({ ...s, distance_unit: v === "metric" ? "km" : "mi", weight_unit: v === "metric" ? "kg" : "lb" }))}
                />
              </DefRow>
              <DefRow label="Temperature">
                <MiniSegmented
                  label="Temperature"
                  disabled={!canEdit}
                  value={p.temperature_unit ?? "F"}
                  options={[
                    ["F", "Fahrenheit"],
                    ["C", "Celsius"],
                  ]}
                  onChange={(v) => set("temperature_unit", v)}
                />
              </DefRow>
              <DefRow label="Currency">
                <select value={p.currency} disabled={!canEdit} onChange={(e) => set("currency", e.target.value)} className={inlineSelect} aria-label="Currency">
                  {(CURRENCIES.includes(p.currency ?? "") ? CURRENCIES : [p.currency ?? "USD", ...CURRENCIES]).map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </DefRow>
              <DefRow label="Week starts on">
                <MiniSegmented
                  label="Week starts on"
                  disabled={!canEdit}
                  value={p.week_start ?? "monday"}
                  options={[
                    ["monday", "Monday"],
                    ["sunday", "Sunday"],
                  ]}
                  onChange={(v) => set("week_start", v)}
                />
              </DefRow>
              <DefRow label="Operating hours">
                <input type="time" value={p.opens_at} disabled={!canEdit} onChange={(e) => set("opens_at", e.target.value)} className={clsx(inlineInput, "w-[100px]")} aria-label="Opens at" />
                <span className="text-muted">to</span>
                <input type="time" value={p.closes_at} disabled={!canEdit} onChange={(e) => set("closes_at", e.target.value)} className={clsx(inlineInput, "w-[100px]")} aria-label="Closes at" />
              </DefRow>
              <div className="border-t border-line pt-3">
                <div className="flex items-center justify-between gap-3 text-[13px]">
                  <span className="text-muted">Operating days</span>
                  <span className="text-[12px] text-muted">
                    {days.length ? `${hour12(p.opens_at ?? "05:00")} to ${hour12(p.closes_at ?? "21:00")}` : "Closed every day"}
                  </span>
                </div>
                <div className="mt-2 grid grid-cols-7 gap-1">
                  {DAYS.map(([d, l]) => (
                    <button
                      key={d}
                      type="button"
                      disabled={!canEdit}
                      aria-pressed={days.includes(d)}
                      onClick={() => set("operating_days", days.includes(d) ? days.filter((x) => x !== d) : DAYS.map(([x]) => x).filter((x) => x === d || days.includes(x)))}
                      className={clsx("h-8 rounded-lg text-[12px]", days.includes(d) ? "bg-ink font-medium text-white" : "bg-white text-muted enabled:hover:text-ink")}
                    >
                      {l}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </SettingsCard>

          <SettingsCard
            title="Customer facing identity"
            subtitle="How you appear in ETA emails, SMS, the tracking page and the customer portal"
          >
            <div>
              <DefRow label="Sender name" hint="The name customers see everywhere">
                {text("sender_name", { maxLength: 120, placeholder: `${company.name} Dispatch` })}
              </DefRow>
              <DefRow label="Brand color" hint="Buttons and links on the tracking page and customer portal">
                <span className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label="Pick a brand color"
                    value={p.brand_color || "#5b3cf2"}
                    disabled={!canEdit}
                    onChange={(e) => set("brand_color", e.target.value)}
                    className="h-8 w-10 cursor-pointer rounded-lg border border-line bg-white p-0.5"
                  />
                  <input
                    value={p.brand_color ?? ""}
                    disabled={!canEdit}
                    onChange={(e) => set("brand_color", e.target.value.trim())}
                    placeholder="Lanewise purple"
                    maxLength={7}
                    aria-label="Brand color hex code"
                    className={clsx(inlineInput, "w-[130px] font-mono")}
                  />
                  {p.brand_color && canEdit && (
                    <button type="button" onClick={() => set("brand_color", "")} className="text-[12px] text-muted hover:text-ink">
                      Reset
                    </button>
                  )}
                </span>
              </DefRow>
              <DefRow label="Reply to">{text("reply_to", { maxLength: 254, inputMode: "email", placeholder: "dispatch@yourcompany.com" })}</DefRow>
              <DefRow label="SMS number">{text("sms_number", { maxLength: 40, inputMode: "tel" })}</DefRow>
              <DefRow label="Include live tracking link" hint="Customers can follow the shipment until delivery">
                <Switch on={p.include_tracking_link ?? false} disabled={!canEdit} onChange={(v) => set("include_tracking_link", v)} label="Include the live tracking link" />
              </DefRow>
            </div>
            <div className="border-t border-line pt-3">
              <p className="eyebrow mb-2">SMS preview</p>
              <p className="rounded-2xl bg-white px-3.5 py-3 text-[13px] leading-snug">
                {sender}: Your delivery arrives at 12:40 PM, inside your 12:00 to 2:00 window.
                {p.include_tracking_link && " Track live: lnws.link/49120"}
              </p>
              <p className="mt-2 text-[12px] text-muted">
                Emails come from {sender}
                {p.reply_to ? ` and replies go to ${p.reply_to}` : ""}. Sending SMS needs an SMS provider, which isn&apos;t connected yet.
              </p>
            </div>
          </SettingsCard>

          {aside}
        </div>
      </div>
    </>
  );
}
