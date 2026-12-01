"use client";

import { MapPin, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";

import { Field } from "@/components/fleet/DriverForm";
import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Avatar, Button, ButtonLink, CompanyMark, Eyebrow, Panel, Pill } from "@/components/ui";
import type { Customer } from "@/lib/api";
import {
  CONTACT_PREFERENCES,
  CONTACT_ROLES,
  CUSTOMER_STATUSES,
  INDUSTRIES,
  PAYMENT_TERMS,
  TIERS,
  contactRoleLabel,
  customerStatusLabel,
  customerStatusTone,
  tierLabel,
} from "@/lib/customers";

import { saveCustomerAction, type ContactDraft, type CustomerDraft, type SiteDraft } from "./actions";

type Member = { id: string; name: string };

const blankContact = (role: ContactDraft["role"]): ContactDraft => ({ name: "", title: "", role, email: "", phone: "" });
const blankSite = (): SiteDraft => ({
  name: "",
  line1: "",
  city: "",
  region: "",
  postal_code: "",
  country: "US",
  receiving_hours: "",
  dock_notes: "",
});

function initial(c?: Customer): CustomerDraft {
  return {
    name: c?.name ?? "",
    legal_name: c?.legal_name ?? "",
    website: c?.website ?? "",
    industry: c?.industry ?? "",
    headquarters: c?.headquarters ?? "",
    account_owner_id: c?.account_owner_id ?? null,
    payment_terms: c?.payment_terms ?? "Net 30",
    credit_limit: c?.credit_limit ? String(Number(c.credit_limit)) : "",
    tier: c?.tier ?? "smb",
    status: c?.status ?? "onboarding",
    weekly_report: c?.weekly_report ?? false,
    contact_preference: c?.contact_preference ?? "",
    notes: c?.notes ?? "",
    contacts: c
      ? c.contacts.map((p) => ({ id: p.id, name: p.name, title: p.title, role: p.role, email: p.email, phone: p.phone }))
      : [blankContact("primary")],
    sites: c
      ? c.locations.map((l) => ({
          id: l.id,
          name: l.name,
          line1: l.line1 ?? "",
          city: l.city ?? "",
          region: l.region ?? "",
          postal_code: l.postal_code ?? "",
          country: l.country ?? "US",
          receiving_hours: l.receiving_hours ?? "",
          dock_notes: l.dock_notes ?? "",
        }))
      : [],
  };
}

function Section({ n, title, action, children }: { n: string; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Panel className="p-6">
      <div className="mb-5 flex items-center gap-3">
        <span className="num flex h-8 w-8 items-center justify-center rounded-full bg-white text-[13px] font-semibold shadow-card">{n}</span>
        <p className="text-[18px] font-medium">{title}</p>
        {action && <span className="ml-auto">{action}</span>}
      </div>
      {children}
    </Panel>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} className="rounded-full p-2 text-muted hover:bg-panel hover:text-bad">
      <Trash2 size={16} />
    </button>
  );
}

export function CustomerEditor({ customer, members }: { customer?: Customer; members: Member[] }) {
  const router = useRouter();
  const [f, setF] = useState<CustomerDraft>(() => initial(customer));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof CustomerDraft>(k: K, v: CustomerDraft[K]) => setF((s) => ({ ...s, [k]: v }));
  const text = (k: "name" | "legal_name" | "website" | "headquarters" | "credit_limit", max: number, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input value={f[k]} maxLength={max} onChange={(e) => set(k, e.target.value)} className={inputClass} {...props} />
  );

  const setContact = (i: number, patch: Partial<ContactDraft>) =>
    setF((s) => ({
      ...s,
      contacts: s.contacts.map((c, j) => {
        if (j === i) return { ...c, ...patch };
        // One primary contact: picking a new one makes the old one "other".
        if (patch.role === "primary" && c.role === "primary") return { ...c, role: "other" };
        return c;
      }),
    }));
  const setSite = (i: number, patch: Partial<SiteDraft>) =>
    setF((s) => ({ ...s, sites: s.sites.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));

  const owner = members.find((m) => m.id === f.account_owner_id);
  const ownerOptions = customer?.account_owner && !customer.account_owner_id ? [{ id: "", name: `${customer.account_owner} (not a member)` }] : [];
  const primary = f.contacts.find((c) => c.role === "primary" && c.name.trim()) ?? f.contacts.find((c) => c.name.trim());
  const cities = [...new Set(f.sites.map((s) => s.city.trim()).filter(Boolean))];
  const sitesLabel = f.sites.filter((s) => s.name.trim()).length;

  const save = () => {
    if (!f.name.trim()) return setError("Enter the company name.");
    if (f.credit_limit && Number.isNaN(Number(f.credit_limit.replace(/[$,\s]/g, "")))) return setError("The credit limit must be a number.");
    const named = f.contacts.filter((c) => c.name.trim());
    if (named.length && !named.some((c) => c.role === "primary")) return setError("Mark one contact as the primary contact.");
    setError(null);
    start(async () => {
      const r = await saveCustomerAction(customer?.id ?? null, f);
      if (!r.ok) return setError(r.error);
      toast(customer ? "Customer saved" : `${f.name.trim()} added`);
      router.push(`/customers/${r.id}`);
    });
  };

  return (
    <>
      <header className="flex items-center gap-4 pb-7">
        <div className="flex-1">
          <p className="eyebrow mb-2">CRM / Customers</p>
          <h1 className="display">{customer ? `Edit ${customer.name}` : "New customer"}</h1>
        </div>
        <ButtonLink href={customer ? `/customers/${customer.id}` : "/customers"}>Cancel</ButtonLink>
        <Button variant="primary" onClick={save} disabled={pending}>
          {pending ? "Saving…" : customer ? "Save changes" : "Add customer"}
        </Button>
      </header>
      {error && (
        <div className="mb-5">
          <Notice tone="bad">{error}</Notice>
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)_360px] gap-5">
        <div className="min-w-0 space-y-5">
          <Section n="01" title="Company & terms">
            <div className="grid grid-cols-2 gap-4">
              <Field label="Company name">{text("name", 200, { required: true, autoFocus: !customer })}</Field>
              <Field label="Legal name">{text("legal_name", 200, { placeholder: "As on invoices" })}</Field>
              <Field label="Website">{text("website", 200, { placeholder: "example.com" })}</Field>
              <Field label="Industry">
                <select value={f.industry} onChange={(e) => set("industry", e.target.value)} className={inputClass}>
                  <option value="">—</option>
                  {[...INDUSTRIES, ...(f.industry && !INDUSTRIES.includes(f.industry) ? [f.industry] : [])].map((i) => (
                    <option key={i}>{i}</option>
                  ))}
                </select>
              </Field>
              <Field label="Headquarters" className="col-span-2 block">
                {text("headquarters", 300, { placeholder: "Street, city, state" })}
              </Field>
              <Field label="Account owner">
                <select value={f.account_owner_id ?? ""} onChange={(e) => set("account_owner_id", e.target.value || null)} className={inputClass}>
                  {ownerOptions.length ? ownerOptions.map((o) => <option key="legacy" value="">{o.name}</option>) : <option value="">Unassigned</option>}
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Payment terms">
                <select value={f.payment_terms} onChange={(e) => set("payment_terms", e.target.value)} className={inputClass}>
                  {[...PAYMENT_TERMS, ...(PAYMENT_TERMS.includes(f.payment_terms) ? [] : [f.payment_terms])].map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </Field>
              <Field label="Credit limit (USD)">{text("credit_limit", 14, { inputMode: "decimal", placeholder: "50,000" })}</Field>
              <Field label="Tier">
                <select value={f.tier} onChange={(e) => set("tier", e.target.value as CustomerDraft["tier"])} className={inputClass}>
                  {TIERS.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Status">
                <select value={f.status} onChange={(e) => set("status", e.target.value as CustomerDraft["status"])} className={inputClass}>
                  {CUSTOMER_STATUSES.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Notes" className="col-span-2 block">
                <textarea rows={3} maxLength={10000} value={f.notes} onChange={(e) => set("notes", e.target.value)} className={`${inputClass} h-auto py-2`} />
              </Field>
            </div>
          </Section>

          <Section
            n="02"
            title="Contacts"
            action={
              <Button size="sm" onClick={() => set("contacts", [...f.contacts, blankContact(f.contacts.some((c) => c.role === "primary") ? "operations" : "primary")])}>
                <Plus size={15} /> Add contact
              </Button>
            }
          >
            <div className="space-y-3">
              {f.contacts.map((c, i) => (
                <div key={c.id ?? `new-${i}`} className="rounded-2xl bg-white p-4">
                  <div className="mb-3 flex items-center gap-3">
                    <Avatar name={c.name || "?"} size={32} />
                    <p className="flex-1 font-medium">{c.name || "New contact"}</p>
                    {c.role === "primary" && <Pill tone="brand">Primary</Pill>}
                    <RemoveButton label={`Remove ${c.name || "contact"}`} onClick={() => set("contacts", f.contacts.filter((_, j) => j !== i))} />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Name">
                      <input value={c.name} maxLength={160} onChange={(e) => setContact(i, { name: e.target.value })} className={inputClass} />
                    </Field>
                    <Field label="Title">
                      <input value={c.title} maxLength={160} onChange={(e) => setContact(i, { title: e.target.value })} className={inputClass} />
                    </Field>
                    <Field label="Role">
                      <select value={c.role} onChange={(e) => setContact(i, { role: e.target.value as ContactDraft["role"] })} className={inputClass}>
                        {CONTACT_ROLES.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Email">
                      <input type="email" value={c.email} maxLength={254} onChange={(e) => setContact(i, { email: e.target.value })} className={inputClass} />
                    </Field>
                    <Field label="Phone">
                      <input type="tel" value={c.phone} maxLength={40} onChange={(e) => setContact(i, { phone: e.target.value })} className={inputClass} />
                    </Field>
                  </div>
                </div>
              ))}
              {f.contacts.length === 0 && <p className="text-[14px] text-muted">No contacts yet.</p>}
            </div>
          </Section>

          <Section
            n="03"
            title="Locations"
            action={
              <Button size="sm" onClick={() => set("sites", [...f.sites, blankSite()])}>
                <Plus size={15} /> Add location
              </Button>
            }
          >
            <div className="space-y-3">
              {f.sites.map((s, i) => (
                <div key={s.id ?? `new-${i}`} className="rounded-2xl bg-white p-4">
                  <div className="mb-3 flex items-center gap-3">
                    <MapPin size={18} className="text-muted" />
                    <p className="flex-1 font-medium">{s.name || "New location"}</p>
                    <RemoveButton label={`Remove ${s.name || "location"}`} onClick={() => set("sites", f.sites.filter((_, j) => j !== i))} />
                  </div>
                  <div className="grid grid-cols-6 gap-3">
                    <Field label="Name" className="col-span-3 block">
                      <input value={s.name} maxLength={160} placeholder="Oakland DC" onChange={(e) => setSite(i, { name: e.target.value })} className={inputClass} />
                    </Field>
                    <Field label="Street" className="col-span-3 block">
                      <input value={s.line1 ?? ""} maxLength={200} onChange={(e) => setSite(i, { line1: e.target.value })} className={inputClass} />
                    </Field>
                    <Field label="City" className="col-span-2 block">
                      <input value={s.city ?? ""} maxLength={120} onChange={(e) => setSite(i, { city: e.target.value })} className={inputClass} />
                    </Field>
                    <Field label="State" className="col-span-1 block">
                      <input value={s.region ?? ""} maxLength={60} onChange={(e) => setSite(i, { region: e.target.value })} className={inputClass} />
                    </Field>
                    <Field label="ZIP" className="col-span-2 block">
                      <input value={s.postal_code ?? ""} maxLength={20} onChange={(e) => setSite(i, { postal_code: e.target.value })} className={inputClass} />
                    </Field>
                    <Field label="Country" className="col-span-1 block">
                      <input value={s.country ?? "US"} maxLength={2} onChange={(e) => setSite(i, { country: e.target.value.toUpperCase() })} className={inputClass} />
                    </Field>
                    <Field label="Receiving hours" className="col-span-3 block">
                      <input value={s.receiving_hours ?? ""} maxLength={120} placeholder="Mon–Fri 6:00–14:00" onChange={(e) => setSite(i, { receiving_hours: e.target.value })} className={inputClass} />
                    </Field>
                    <Field label="Dock notes" className="col-span-3 block">
                      <input value={s.dock_notes ?? ""} maxLength={2000} placeholder="Doors 4–9, liftgate needed" onChange={(e) => setSite(i, { dock_notes: e.target.value })} className={inputClass} />
                    </Field>
                  </div>
                </div>
              ))}
              {f.sites.length === 0 && <p className="text-[14px] text-muted">No locations yet. Add the sites you pick up from or deliver to.</p>}
            </div>
          </Section>
        </div>

        <aside className="space-y-5 self-start">
          <Panel className="p-5">
            <div className="flex items-center gap-3">
              <CompanyMark name={f.name || "New customer"} size={48} />
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate text-[17px] font-medium">{f.name || "New customer"}</p>
                <p className="truncate text-[13px] text-muted">{f.legal_name || f.website || "—"}</p>
              </div>
              <Pill tone={customerStatusTone[f.status]}>{customerStatusLabel[f.status]}</Pill>
            </div>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {[tierLabel[f.tier], f.industry, f.payment_terms, sitesLabel ? `${sitesLabel} location${sitesLabel === 1 ? "" : "s"}` : null, ...cities.slice(0, 3)]
                .filter(Boolean)
                .map((t) => (
                  <span key={t} className="rounded-full bg-white px-2.5 py-1 text-[12.5px] text-ink-2">
                    {t}
                  </span>
                ))}
            </div>
            <dl className="mt-4 space-y-2 text-[13.5px]">
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Owner</dt>
                <dd className="font-medium">{owner?.name ?? "Unassigned"}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Primary contact</dt>
                <dd className="truncate font-medium">{primary ? `${primary.name}${primary.role !== "primary" ? ` (${contactRoleLabel[primary.role]})` : ""}` : "—"}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Credit limit</dt>
                <dd className="num font-medium">{f.credit_limit ? `$${Number(f.credit_limit.replace(/[$,\s]/g, "")).toLocaleString("en-US")}` : "—"}</dd>
              </div>
            </dl>
          </Panel>

          <Panel className="p-5">
            <Eyebrow>Preferences</Eyebrow>
            <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-2xl bg-white p-3.5 text-[14px]">
              <input type="checkbox" checked={f.weekly_report} onChange={(e) => set("weekly_report", e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand" />
              <span>
                <span className="block font-medium">Weekly on-time report</span>
                <span className="text-[13px] text-muted">
                  Every Monday after 8:00 AM, the primary contact gets last week&apos;s deliveries, on-time rate and late loads.
                </span>
              </span>
            </label>
            <div className="mt-3">
              <Field label="Contact preference">
                <select value={f.contact_preference} onChange={(e) => set("contact_preference", e.target.value)} className={inputClass}>
                  <option value="">No preference</option>
                  {[...CONTACT_PREFERENCES, ...(f.contact_preference && !CONTACT_PREFERENCES.includes(f.contact_preference) ? [f.contact_preference] : [])].map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </Field>
            </div>
          </Panel>
        </aside>
      </div>
    </>
  );
}
