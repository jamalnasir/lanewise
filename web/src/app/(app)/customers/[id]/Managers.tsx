"use client";

import { FileText, MapPin, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";

import { Dialog, Field } from "@/components/fleet/DriverForm";
import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button, Pill } from "@/components/ui";
import type { CustomerContract, CustomerSite } from "@/lib/api";
import { fmtDateWith } from "@/lib/format";

import { removeContractAction, removeSiteAction, saveContractAction, saveSiteAction, sendTestReportAction } from "../actions";

type Doc = { id: string; filename: string };

/** A calendar date ("2027-01-31"), shown as given rather than shifted into a time zone. */
const calendarDate = (d: string) => fmtDateWith(`${d}T12:00:00Z`, "UTC", { month: "short", day: "numeric", year: "numeric" });

function renewTone(days: number) {
  return days < 0 ? "bad" : days <= 30 ? "warn" : "brand";
}

export function RenewBadge({ days }: { days: number | null | undefined }) {
  if (days === null || days === undefined) return null;
  const text = days < 0 ? `Renewal ${-days} days overdue` : days === 0 ? "Renews today" : `Renews in ${days} day${days === 1 ? "" : "s"}`;
  return <Pill tone={renewTone(days)}>{text}</Pill>;
}

function useMutation() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const exec = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string, after?: () => void) => {
    setError(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) return setError(r.error);
      toast(done);
      after?.();
      router.refresh();
    });
  };
  return { pending, error, setError, exec };
}

/* ---------- Addresses (customer locations) ---------- */

function SiteDialog({ customerId, site, onClose }: { customerId: string; site: CustomerSite | null; onClose: () => void }) {
  const { pending, error, exec } = useMutation();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const g = (k: string) => String(f.get(k) ?? "").trim();
    exec(
      () =>
        saveSiteAction(customerId, site?.id ?? null, {
          name: g("name"),
          line1: g("line1"),
          city: g("city"),
          region: g("region"),
          postal_code: g("postal_code"),
          country: (g("country") || "US").toUpperCase(),
          receiving_hours: g("receiving_hours"),
          dock_notes: g("dock_notes"),
        }),
      site ? "Location saved" : "Location added",
      onClose,
    );
  };
  return (
    <Dialog title={site ? `Edit ${site.name}` : "Add location"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="grid grid-cols-6 gap-4">
          <Field label="Name" className="col-span-6 block">
            <input name="name" required maxLength={160} defaultValue={site?.name} placeholder="Oakland DC" className={inputClass} autoFocus />
          </Field>
          <Field label="Street" className="col-span-6 block">
            <input name="line1" maxLength={200} defaultValue={site?.line1 ?? ""} className={inputClass} />
          </Field>
          <Field label="City" className="col-span-3 block">
            <input name="city" maxLength={120} defaultValue={site?.city ?? ""} className={inputClass} />
          </Field>
          <Field label="State" className="col-span-1 block">
            <input name="region" maxLength={60} defaultValue={site?.region ?? ""} className={inputClass} />
          </Field>
          <Field label="ZIP" className="col-span-2 block">
            <input name="postal_code" maxLength={20} defaultValue={site?.postal_code ?? ""} className={inputClass} />
          </Field>
          <Field label="Country" className="col-span-2 block">
            <input name="country" maxLength={2} defaultValue={site?.country ?? "US"} className={inputClass} />
          </Field>
          <Field label="Receiving hours" className="col-span-4 block">
            <input name="receiving_hours" maxLength={120} defaultValue={site?.receiving_hours ?? ""} placeholder="Mon–Fri 6:00–14:00" className={inputClass} />
          </Field>
          <Field label="Dock notes" className="col-span-6 block">
            <textarea name="dock_notes" rows={3} maxLength={2000} defaultValue={site?.dock_notes ?? ""} className={`${inputClass} h-auto py-2`} />
          </Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? "Saving…" : site ? "Save location" : "Add location"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function SitesManager({ customerId, sites, canEdit }: { customerId: string; sites: CustomerSite[]; canEdit: boolean }) {
  const [editing, setEditing] = useState<CustomerSite | null | "new">(null);
  const { pending, error, exec } = useMutation();
  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-[15px] font-medium">Addresses</h2>
        {canEdit && (
          <Button size="sm" onClick={() => setEditing("new")}>
            <Plus size={15} /> Add location
          </Button>
        )}
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="grid grid-cols-2 gap-4">
        {sites.map((s) => (
          <div key={s.id} className="rounded-3xl bg-panel p-5">
            <div className="flex items-start gap-3">
              <MapPin size={18} className="mt-0.5 text-muted" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">{s.name}</p>
                <p className="text-[12.5px] text-muted">
                  {[s.line1, [s.city, s.region].filter(Boolean).join(", "), s.postal_code].filter(Boolean).join(" · ") || "No address"}
                </p>
              </div>
              {canEdit && (
                <span className="flex">
                  <button type="button" onClick={() => setEditing(s)} className="rounded-full p-2 text-muted hover:bg-white hover:text-ink" aria-label={`Edit ${s.name}`}>
                    <Pencil size={15} />
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => confirm(`Remove ${s.name}?`) && exec(() => removeSiteAction(customerId, s.id), "Location removed")}
                    className="rounded-full p-2 text-muted hover:bg-white hover:text-bad"
                    aria-label={`Remove ${s.name}`}
                  >
                    <Trash2 size={15} />
                  </button>
                </span>
              )}
            </div>
            <dl className="mt-3 space-y-1.5 text-[12.5px]">
              <div className="flex gap-3">
                <dt className="w-32 shrink-0 text-muted">Receiving hours</dt>
                <dd>{s.receiving_hours || "—"}</dd>
              </div>
              <div className="flex gap-3">
                <dt className="w-32 shrink-0 text-muted">Dock notes</dt>
                <dd className="whitespace-pre-line">{s.dock_notes || "—"}</dd>
              </div>
            </dl>
          </div>
        ))}
      </div>
      {sites.length === 0 && <p className="rounded-3xl bg-panel p-8 text-center text-[13px] text-muted">No locations yet.</p>}
      {editing && <SiteDialog customerId={customerId} site={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

/* ---------- Contracts ---------- */

function ContractDialog({ customerId, contract, docs, onClose }: { customerId: string; contract: CustomerContract | null; docs: Doc[]; onClose: () => void }) {
  const { pending, error, exec } = useMutation();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const g = (k: string) => String(f.get(k) ?? "").trim();
    exec(
      () =>
        saveContractAction(customerId, contract?.id ?? null, {
          name: g("name"),
          starts_on: g("starts_on") || null,
          renews_on: g("renews_on") || null,
          notes: g("notes"),
          document_id: g("document_id") || null,
        }),
      contract ? "Contract saved" : "Contract added",
      onClose,
    );
  };
  return (
    <Dialog title={contract ? `Edit ${contract.name}` : "Add contract"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Name" className="col-span-2 block">
            <input name="name" required maxLength={160} defaultValue={contract?.name} placeholder="Master services agreement" className={inputClass} autoFocus />
          </Field>
          <Field label="Starts">
            <input type="date" name="starts_on" defaultValue={contract?.starts_on ?? ""} className={inputClass} />
          </Field>
          <Field label="Renews">
            <input type="date" name="renews_on" defaultValue={contract?.renews_on ?? ""} className={inputClass} />
          </Field>
          <Field label="Document" className="col-span-2 block">
            <select name="document_id" defaultValue={contract?.document_id ?? ""} className={inputClass}>
              <option value="">None</option>
              {docs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.filename}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Notes" className="col-span-2 block">
            <textarea name="notes" rows={3} maxLength={4000} defaultValue={contract?.notes ?? ""} className={`${inputClass} h-auto py-2`} />
          </Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? "Saving…" : contract ? "Save contract" : "Add contract"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function ContractsManager({
  customerId,
  contracts,
  docs,
  canEdit,
}: {
  customerId: string;
  contracts: CustomerContract[];
  docs: Doc[];
  canEdit: boolean;
}) {
  const [editing, setEditing] = useState<CustomerContract | null | "new">(null);
  const { pending, error, exec } = useMutation();
  const docName = new Map(docs.map((d) => [d.id, d.filename]));
  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-[15px] font-medium">Contracts</h2>
        {canEdit && (
          <Button size="sm" onClick={() => setEditing("new")}>
            <Plus size={15} /> Add contract
          </Button>
        )}
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
      <ul className="divide-y divide-line rounded-3xl bg-panel px-5">
        {contracts.map((k) => (
          <li key={k.id} className="flex items-center gap-4 py-4">
            <FileText size={18} className="text-muted" />
            <div className="min-w-0 flex-1 leading-tight">
              <p className="font-medium">{k.name}</p>
              <p className="text-[12.5px] text-muted">
                {k.starts_on ? `Started ${calendarDate(k.starts_on)}` : "No start date"}
                {k.renews_on ? ` · Renews ${calendarDate(k.renews_on)}` : ""}
                {k.document_id ? (
                  <>
                    {" · "}
                    <a href={`/api/documents/${k.document_id}`} className="text-brand hover:underline">
                      {docName.get(k.document_id) ?? "Document"}
                    </a>
                  </>
                ) : null}
              </p>
              {k.notes && <p className="mt-1 text-[12.5px] whitespace-pre-line">{k.notes}</p>}
            </div>
            <RenewBadge days={k.renews_in_days} />
            {canEdit && (
              <span className="flex">
                <button type="button" onClick={() => setEditing(k)} className="rounded-full p-2 text-muted hover:bg-white hover:text-ink" aria-label={`Edit ${k.name}`}>
                  <Pencil size={15} />
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => confirm(`Remove ${k.name}?`) && exec(() => removeContractAction(customerId, k.id), "Contract removed")}
                  className="rounded-full p-2 text-muted hover:bg-white hover:text-bad"
                  aria-label={`Remove ${k.name}`}
                >
                  <Trash2 size={15} />
                </button>
              </span>
            )}
          </li>
        ))}
        {contracts.length === 0 && <li className="py-8 text-center text-[13px] text-muted">No contracts yet.</li>}
      </ul>
      {editing && <ContractDialog customerId={customerId} contract={editing === "new" ? null : editing} docs={docs} onClose={() => setEditing(null)} />}
    </div>
  );
}

/* ---------- Weekly report ---------- */

export function TestReportButton({ customerId }: { customerId: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div>
      <Button
        size="sm"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await sendTestReportAction(customerId);
            if (!r.ok) return setError(r.error);
            toast(`Test report sent to ${r.report.to}`, `${r.report.delivered} delivered · ${r.report.late.length} late`);
          })
        }
      >
        <Send size={14} /> {pending ? "Sending…" : "Send a test report now"}
      </Button>
      {error && <p className="mt-2 text-[12px] text-bad">{error}</p>}
    </div>
  );
}
