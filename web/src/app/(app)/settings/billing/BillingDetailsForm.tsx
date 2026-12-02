"use client";

import clsx from "clsx";
import { Check } from "lucide-react";
import { useState, useTransition } from "react";

import { SettingsActions } from "@/components/settings/SettingsTopbar";
import { DefRow, inlineInput } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";
import type { BillingDetails } from "@/lib/api";

import { saveBillingDetailsAction } from "../actions";

const FIELDS: { key: keyof BillingDetails; label: string; placeholder?: string; type?: string; max: number }[] = [
  { key: "billing_contact", label: "Billing contact", placeholder: "Name", max: 160 },
  { key: "invoice_email", label: "Invoice email", placeholder: "billing@yourcompany.com", type: "email", max: 254 },
  { key: "purchase_order", label: "Purchase order", placeholder: "PO-2026-118", max: 60 },
  { key: "tax_id", label: "Tax ID", placeholder: "EIN or VAT number", max: 40 },
  { key: "billing_address", label: "Billing address", placeholder: "Street, city, state", max: 300 },
];

/** Billing details as label/value rows; "Save changes" sits in the page header. */
export function BillingDetailsForm({ details, canEdit }: { details: BillingDetails; canEdit: boolean }) {
  const [d, setD] = useState(details);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const dirty = JSON.stringify(d) !== JSON.stringify(details);
  const save = () =>
    start(async () => {
      const r = await saveBillingDetailsAction(d);
      if (r.ok) toast(r.message ?? "Saved");
      else setError(r.error);
    });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      {canEdit && (
        <SettingsActions>
          {error && <span className="max-w-[320px] truncate text-[12.5px] text-bad">{error}</span>}
          {dirty && !error && <span className="text-[12.5px] text-muted">Unsaved changes</span>}
          <Button variant="primary" className="h-10" onClick={save} disabled={!dirty || pending}>
            <Check size={16} /> {pending ? "Saving…" : "Save changes"}
          </Button>
        </SettingsActions>
      )}
      {FIELDS.map((f) => (
        <DefRow key={f.key} label={f.label}>
          <input
            type={f.type ?? "text"}
            value={d[f.key] ?? ""}
            maxLength={f.max}
            placeholder={f.placeholder}
            disabled={!canEdit}
            aria-label={f.label}
            onChange={(e) => {
              setD((s) => ({ ...s, [f.key]: e.target.value }));
              setError(null);
            }}
            className={clsx(inlineInput, "max-w-[240px]")}
          />
        </DefRow>
      ))}
      {/* Enter in a field saves, as before. */}
      <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
    </form>
  );
}
