"use client";

import clsx from "clsx";
import { Check, Mail, MapPin, Phone, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";

import { Notice } from "@/components/forms";
import { Topbar } from "@/components/shell/Topbar";
import { toast } from "@/components/shell/Toaster";
import { Avatar, Button, ButtonLink, CompanyMark, Pill } from "@/components/ui";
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

/** The reference's compact form control: 40px, 10px radius, hairline border on the grey section. */
const field =
  "h-10 w-full rounded-[10px] border border-line bg-panel px-3 text-[13px] outline-none transition placeholder:text-faint hover:border-line-strong focus:border-brand focus:bg-white focus:ring-4 focus:ring-brand-100";
const fieldOnWhite = field.replace("bg-panel", "bg-white");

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

function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={clsx("block min-w-0", className)}>
      <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{label}</span>
      {children}
    </label>
  );
}

function Section({ n, title, sub, action, children }: { n: string; title: string; sub: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-3xl bg-panel p-5">
      <div className="mb-4 flex items-start gap-3">
        <span className="num flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-ink text-[11px] font-medium text-white">{n}</span>
        <div className="min-w-0 flex-1 leading-tight">
          <h2 className="text-[15px] font-medium">{title}</h2>
          <p className="mt-0.5 text-[12px] text-muted">{sub}</p>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function AddLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="mt-1 inline-flex items-center gap-1 text-[12px] font-medium text-brand hover:underline">
      <Plus size={14} /> {children}
    </button>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} className="rounded-full p-1.5 text-muted hover:bg-panel hover:text-bad">
      <Trash2 size={15} />
    </button>
  );
}

function Toggle({ on, onChange, label, sub }: { on: boolean; onChange: (v: boolean) => void; label: string; sub: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 border-b border-line py-3 last:border-b-0">
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block text-[13px] font-medium">{label}</span>
        <span className="mt-1 block text-[12px] text-muted">{sub}</span>
      </span>
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="peer sr-only" />
      <span
        aria-hidden
        className={clsx(
          "relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors peer-focus-visible:ring-4 peer-focus-visible:ring-brand-100",
          on ? "bg-brand" : "bg-line-strong",
        )}
      >
        <span className={clsx("absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-[left]", on ? "left-[18px]" : "left-0.5")} />
      </span>
    </label>
  );
}

export function CustomerEditor({ customer, members }: { customer?: Customer; members: Member[] }) {
  const router = useRouter();
  const [f, setF] = useState<CustomerDraft>(() => initial(customer));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof CustomerDraft>(k: K, v: CustomerDraft[K]) => setF((s) => ({ ...s, [k]: v }));
  const text = (k: "name" | "legal_name" | "website" | "headquarters" | "credit_limit", max: number, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input value={f[k]} maxLength={max} onChange={(e) => set(k, e.target.value)} className={field} {...props} />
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

  const back = customer ? `/customers/${customer.id}` : "/customers";
  return (
    <>
      <Topbar
        back={back}
        breadcrumb={customer ? `Customers / ${customer.name} / Edit` : "Customers / New"}
        title={customer ? `Edit ${customer.name}` : "New customer"}
        actions={
          <>
            <ButtonLink href={back}>Cancel</ButtonLink>
            <Button variant="primary" onClick={save} disabled={pending}>
              <Check size={16} /> {pending ? "Saving…" : customer ? "Save changes" : "Create customer"}
            </Button>
          </>
        }
      />
      {error && (
        <div className="mb-5">
          <Notice tone="bad">{error}</Notice>
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)_minmax(300px,400px)] gap-5">
        <div className="min-w-0 space-y-5">
          <Section n="01" title="Company and terms" sub="Who they are and how they pay">
            <div className="grid grid-cols-4 gap-x-3 gap-y-4">
              <Field label="Company name">{text("name", 200, { required: true, autoFocus: !customer })}</Field>
              <Field label="Legal name">{text("legal_name", 200, { placeholder: "As on invoices" })}</Field>
              <Field label="Website">{text("website", 200, { placeholder: "example.com" })}</Field>
              <Field label="Industry">
                <select value={f.industry} onChange={(e) => set("industry", e.target.value)} className={field}>
                  <option value="">—</option>
                  {[...INDUSTRIES, ...(f.industry && !INDUSTRIES.includes(f.industry) ? [f.industry] : [])].map((i) => (
                    <option key={i}>{i}</option>
                  ))}
                </select>
              </Field>
              <Field label="Headquarters" className="col-span-2">
                {text("headquarters", 300, { placeholder: "Street, city, state" })}
              </Field>
              <Field label="Account owner">
                <select value={f.account_owner_id ?? ""} onChange={(e) => set("account_owner_id", e.target.value || null)} className={field}>
                  {ownerOptions.length ? ownerOptions.map((o) => <option key="legacy" value="">{o.name}</option>) : <option value="">Unassigned</option>}
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Payment terms">
                <select value={f.payment_terms} onChange={(e) => set("payment_terms", e.target.value)} className={field}>
                  {[...PAYMENT_TERMS, ...(PAYMENT_TERMS.includes(f.payment_terms) ? [] : [f.payment_terms])].map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </Field>
              <Field label="Credit limit (USD)">{text("credit_limit", 14, { inputMode: "decimal", placeholder: "50,000" })}</Field>
              <Field label="Tier">
                <select value={f.tier} onChange={(e) => set("tier", e.target.value as CustomerDraft["tier"])} className={field}>
                  {TIERS.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Status">
                <select value={f.status} onChange={(e) => set("status", e.target.value as CustomerDraft["status"])} className={field}>
                  {CUSTOMER_STATUSES.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Notes" className="col-span-4">
                <textarea rows={2} maxLength={10000} value={f.notes} onChange={(e) => set("notes", e.target.value)} className={clsx(field, "h-auto py-2.5")} />
              </Field>
            </div>
          </Section>

          <Section
            n="02"
            title="Contacts"
            sub="Who you email about loads, invoices and delivery changes"
            action={
              <AddLink onClick={() => set("contacts", [...f.contacts, blankContact(f.contacts.some((c) => c.role === "primary") ? "operations" : "primary")])}>
                Add contact
              </AddLink>
            }
          >
            <div className="space-y-2">
              {f.contacts.map((c, i) => (
                <div key={c.id ?? `new-${i}`} className={clsx("rounded-2xl border bg-white p-3", c.role === "primary" ? "border-brand-200" : "border-line")}>
                  <div className="grid grid-cols-[28px_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1.3fr)_minmax(0,1fr)_auto] items-end gap-2.5">
                    <span className="pb-1.5">
                      <Avatar name={c.name || "?"} size={28} />
                    </span>
                    <Field label="Name">
                      <input value={c.name} maxLength={160} onChange={(e) => setContact(i, { name: e.target.value })} className={fieldOnWhite} placeholder="Full name" />
                    </Field>
                    <Field label="Title">
                      <input value={c.title} maxLength={160} onChange={(e) => setContact(i, { title: e.target.value })} className={fieldOnWhite} placeholder="Logistics manager" />
                    </Field>
                    <Field label="Role">
                      <select value={c.role} onChange={(e) => setContact(i, { role: e.target.value as ContactDraft["role"] })} className={fieldOnWhite}>
                        {CONTACT_ROLES.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Email">
                      <span className="relative block">
                        <Mail size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
                        <input type="email" value={c.email} maxLength={254} onChange={(e) => setContact(i, { email: e.target.value })} className={clsx(fieldOnWhite, "pl-8")} />
                      </span>
                    </Field>
                    <Field label="Phone">
                      <span className="relative block">
                        <Phone size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
                        <input type="tel" value={c.phone} maxLength={40} onChange={(e) => setContact(i, { phone: e.target.value })} className={clsx(fieldOnWhite, "pl-8")} />
                      </span>
                    </Field>
                    <span className="pb-1.5">
                      <RemoveButton label={`Remove ${c.name || "contact"}`} onClick={() => set("contacts", f.contacts.filter((_, j) => j !== i))} />
                    </span>
                  </div>
                </div>
              ))}
              {f.contacts.length === 0 && <p className="text-[12px] text-muted">No contacts yet.</p>}
            </div>
          </Section>

          <Section
            n="03"
            title="Locations"
            sub="Pickup and delivery points with receiving hours"
            action={<AddLink onClick={() => set("sites", [...f.sites, blankSite()])}>Add location</AddLink>}
          >
            <div className="space-y-2">
              {f.sites.map((s, i) => (
                <div key={s.id ?? `new-${i}`} className="rounded-2xl border border-line bg-white p-3">
                  <div className="mb-3 flex items-center gap-2.5">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-panel text-muted">
                      <MapPin size={15} />
                    </span>
                    <p className="min-w-0 flex-1 truncate text-[13px] font-medium">{s.name || "New location"}</p>
                    <RemoveButton label={`Remove ${s.name || "location"}`} onClick={() => set("sites", f.sites.filter((_, j) => j !== i))} />
                  </div>
                  <div className="grid grid-cols-8 gap-2.5">
                    <Field label="Name" className="col-span-3">
                      <input value={s.name} maxLength={160} placeholder="Oakland DC" onChange={(e) => setSite(i, { name: e.target.value })} className={fieldOnWhite} />
                    </Field>
                    <Field label="Street" className="col-span-5">
                      <input value={s.line1 ?? ""} maxLength={200} onChange={(e) => setSite(i, { line1: e.target.value })} className={fieldOnWhite} />
                    </Field>
                    <Field label="City" className="col-span-3">
                      <input value={s.city ?? ""} maxLength={120} onChange={(e) => setSite(i, { city: e.target.value })} className={fieldOnWhite} />
                    </Field>
                    <Field label="State" className="col-span-1">
                      <input value={s.region ?? ""} maxLength={60} onChange={(e) => setSite(i, { region: e.target.value })} className={fieldOnWhite} />
                    </Field>
                    <Field label="ZIP" className="col-span-2">
                      <input value={s.postal_code ?? ""} maxLength={20} onChange={(e) => setSite(i, { postal_code: e.target.value })} className={fieldOnWhite} />
                    </Field>
                    <Field label="Country" className="col-span-2">
                      <input value={s.country ?? "US"} maxLength={2} onChange={(e) => setSite(i, { country: e.target.value.toUpperCase() })} className={fieldOnWhite} />
                    </Field>
                    <Field label="Receiving hours" className="col-span-3">
                      <input value={s.receiving_hours ?? ""} maxLength={120} placeholder="Mon–Fri 6:00–14:00" onChange={(e) => setSite(i, { receiving_hours: e.target.value })} className={fieldOnWhite} />
                    </Field>
                    <Field label="Dock notes" className="col-span-5">
                      <input value={s.dock_notes ?? ""} maxLength={2000} placeholder="Doors 4–9, liftgate needed" onChange={(e) => setSite(i, { dock_notes: e.target.value })} className={fieldOnWhite} />
                    </Field>
                  </div>
                </div>
              ))}
              {f.sites.length === 0 && <p className="text-[12px] text-muted">No locations yet. Add the sites you pick up from or deliver to.</p>}
            </div>
          </Section>
        </div>

        <aside className="space-y-5 self-start">
          <section className="rounded-3xl bg-panel p-4">
            <div className="flex items-start gap-3">
              <CompanyMark name={f.name || "New customer"} size={40} />
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate text-[15px] font-medium">{f.name || "New customer"}</p>
                <p className="eyebrow mt-1 truncate">{[f.industry, cities[0] ?? f.headquarters].filter(Boolean).join(" · ") || f.legal_name || "—"}</p>
              </div>
              <Pill tone={customerStatusTone[f.status]} className="!px-2 !py-0.5">
                {customerStatusLabel[f.status]}
              </Pill>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {[tierLabel[f.tier], sitesLabel ? `${sitesLabel} location${sitesLabel === 1 ? "" : "s"}` : null, f.payment_terms, ...cities.slice(0, 2)]
                .filter(Boolean)
                .map((t) => (
                  <span key={t} className="rounded-full bg-white px-2 py-0.5 text-[12px] text-ink-2">
                    {t}
                  </span>
                ))}
            </div>
            <dl className="mt-3 border-t border-line">
              {[
                ["Owner", owner?.name ?? "Unassigned"],
                ["Primary contact", primary ? `${primary.name}${primary.role !== "primary" ? ` (${contactRoleLabel[primary.role]})` : ""}` : "—"],
                ["Credit limit", f.credit_limit ? `$${Number(f.credit_limit.replace(/[$,\s]/g, "")).toLocaleString("en-US")}` : "—"],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 border-b border-line py-2.5 last:border-b-0">
                  <dt className="text-[12px] text-muted">{k}</dt>
                  <dd className="num truncate text-[13px]">{v}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="rounded-3xl bg-panel p-4">
            <h2 className="text-[15px] font-medium">Portal and updates</h2>
            <div className="mt-2">
              <Toggle
                on={f.weekly_report}
                onChange={(v) => set("weekly_report", v)}
                label="Weekly on-time report"
                sub={`Every Monday after 8:00 AM to ${primary?.name || "the primary contact"}: last week's deliveries, on-time rate and late loads.`}
              />
            </div>
            <div className="mt-3">
              <Field label="Contact preference">
                <select value={f.contact_preference} onChange={(e) => set("contact_preference", e.target.value)} className={fieldOnWhite}>
                  <option value="">No preference</option>
                  {[...CONTACT_PREFERENCES, ...(f.contact_preference && !CONTACT_PREFERENCES.includes(f.contact_preference) ? [f.contact_preference] : [])].map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </Field>
            </div>
          </section>
        </aside>
      </div>
    </>
  );
}
