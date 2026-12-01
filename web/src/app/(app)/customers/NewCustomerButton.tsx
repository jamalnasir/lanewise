"use client";

import { Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type FormEvent } from "react";

import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";

import { createCustomerAction, type NewCustomer } from "./actions";

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={className ?? "block"}>
      <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">{label}</span>
      {children}
    </label>
  );
}

function Dialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const get = (k: string) => String(f.get(k) ?? "").trim();
    setError(null);
    start(async () => {
      const r = await createCustomerAction({
        name: get("name"),
        tier: get("tier") as NewCustomer["tier"],
        payment_terms: get("payment_terms"),
        contact: { name: get("contact_name"), title: get("contact_title"), email: get("contact_email"), phone: get("contact_phone") },
      });
      if (r.ok) {
        toast(`${get("name")} added`);
        router.push(`/customers/${r.id}`);
      } else setError(r.error);
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-labelledby="new-customer-title">
      <button className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <form onSubmit={submit} className="relative w-full max-w-[540px] space-y-4 rounded-[28px] bg-white p-7 shadow-pop">
        <div className="flex items-start justify-between gap-4">
          <h2 id="new-customer-title" className="text-[22px] font-medium tracking-[-0.02em]">
            New customer
          </h2>
          <button type="button" onClick={onClose} className="rounded-full p-2 hover:bg-panel" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Company name" className="col-span-2 block">
            <input name="name" required maxLength={200} autoFocus className={inputClass} />
          </Field>
          <Field label="Tier">
            <select name="tier" defaultValue="smb" className={inputClass}>
              <option value="enterprise">Enterprise</option>
              <option value="mid_market">Mid-market</option>
              <option value="smb">Small business</option>
            </select>
          </Field>
          <Field label="Payment terms">
            <select name="payment_terms" defaultValue="Net 30" className={inputClass}>
              {["Prepaid", "Net 15", "Net 30", "Net 45", "Net 60"].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </Field>
        </div>
        <fieldset className="grid grid-cols-2 gap-4">
          <legend className="mb-2 text-[14.5px] font-medium">Main contact (optional)</legend>
          <Field label="Name">
            <input name="contact_name" maxLength={160} className={inputClass} />
          </Field>
          <Field label="Title">
            <input name="contact_title" maxLength={160} className={inputClass} />
          </Field>
          <Field label="Email">
            <input name="contact_email" type="email" maxLength={254} className={inputClass} />
          </Field>
          <Field label="Phone">
            <input name="contact_phone" maxLength={40} className={inputClass} />
          </Field>
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={pending}>
            <Plus size={16} /> {pending ? "Adding…" : "Add customer"}
          </Button>
        </div>
      </form>
    </div>
  );
}

export function NewCustomerButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        <Plus size={18} /> New customer
      </Button>
      {open && <Dialog onClose={() => setOpen(false)} />}
    </>
  );
}
