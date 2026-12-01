"use client";

import { useState, useTransition } from "react";

import { Field, inputClass } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";
import type { BillingDetails } from "@/lib/api";

import { saveBillingDetailsAction } from "../actions";

const FIELDS: { key: keyof BillingDetails; label: string; placeholder?: string; type?: string; max: number }[] = [
  { key: "billing_contact", label: "Billing contact", max: 160 },
  { key: "invoice_email", label: "Invoice email", placeholder: "billing@yourcompany.com", type: "email", max: 254 },
  { key: "purchase_order", label: "Purchase order", placeholder: "PO-2026-118", max: 60 },
  { key: "tax_id", label: "Tax ID", placeholder: "EIN or VAT number", max: 40 },
  { key: "billing_address", label: "Billing address", max: 300 },
];

export function BillingDetailsForm({ details, canEdit }: { details: BillingDetails; canEdit: boolean }) {
  const [d, setD] = useState(details);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const dirty = JSON.stringify(d) !== JSON.stringify(details);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await saveBillingDetailsAction(d);
          if (r.ok) toast(r.message ?? "Saved");
          else setError(r.error);
        });
      }}
      className="space-y-4"
    >
      {FIELDS.map((f) => (
        <Field key={f.key} label={f.label}>
          <input
            type={f.type ?? "text"}
            value={d[f.key] ?? ""}
            maxLength={f.max}
            placeholder={f.placeholder}
            disabled={!canEdit}
            onChange={(e) => {
              setD((s) => ({ ...s, [f.key]: e.target.value }));
              setError(null);
            }}
            className={inputClass}
          />
        </Field>
      ))}
      {canEdit && (
        <div className="flex items-center justify-end gap-3">
          {error && <span className="text-[13.5px] text-bad">{error}</span>}
          <Button type="submit" variant="primary" disabled={!dirty || pending}>
            {pending ? "Saving…" : "Save details"}
          </Button>
        </div>
      )}
    </form>
  );
}
