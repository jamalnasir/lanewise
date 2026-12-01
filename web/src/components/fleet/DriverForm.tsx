"use client";

import { Pencil, Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type FormEvent, type ReactNode } from "react";

import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";
import type { Driver } from "@/lib/api";

import { createDriverAction, updateDriverAction } from "@/app/(app)/drivers/actions";

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-label={title}>
      <button className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <div className={`relative max-h-[calc(100dvh-2rem)] w-full ${wide ? "max-w-[760px]" : "max-w-[560px]"} overflow-y-auto rounded-[28px] bg-white p-7 shadow-pop`}>
        <div className="mb-4 flex items-start justify-between gap-4">
          <h2 className="text-[22px] font-medium tracking-[-0.02em]">{title}</h2>
          <button type="button" onClick={onClose} className="rounded-full p-2 hover:bg-panel" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={className ?? "block"}>
      <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">{label}</span>
      {children}
    </label>
  );
}

type VehicleOption = { id: string; code: string; kind: string };

function DriverFields({ d, vehicles }: { d?: Driver; vehicles: VehicleOption[] }) {
  return (
    <div className="grid grid-cols-2 gap-4">
      <Field label="Full name" className="col-span-2 block">
        <input name="name" required maxLength={120} defaultValue={d?.name} className={inputClass} />
      </Field>
      <Field label="Phone">
        <input name="phone" maxLength={30} defaultValue={d?.phone} className={inputClass} />
      </Field>
      <Field label="Email">
        <input name="email" type="email" maxLength={254} defaultValue={d?.email} className={inputClass} />
      </Field>
      <Field label="Home base">
        <input name="home_base" maxLength={120} defaultValue={d?.home_base} placeholder="e.g. Oakland DC" className={inputClass} />
      </Field>
      <Field label="Usual vehicle">
        <select name="vehicle_id" defaultValue={d?.vehicle?.id ?? ""} className={inputClass}>
          <option value="">None</option>
          {vehicles.map((v) => (
            <option key={v.id} value={v.id}>
              {v.code}
              {v.kind ? ` · ${v.kind}` : ""}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Licence class">
        <select name="license_class" defaultValue={d?.license_class ?? "CDL-A"} className={inputClass}>
          {["CDL-A", "CDL-B", "CDL-C", "Class C", ""].map((c) => (
            <option key={c} value={c}>
              {c || "Other / none"}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Licence expires">
        <input name="license_expires_on" type="date" defaultValue={d?.license_expires_on ?? ""} className={inputClass} />
      </Field>
      <Field label="Medical card expires">
        <input name="medical_expires_on" type="date" defaultValue={d?.medical_expires_on ?? ""} className={inputClass} />
      </Field>
      <Field label="Hired">
        <input name="hired_on" type="date" defaultValue={d?.hired_on ?? ""} className={inputClass} />
      </Field>
      <Field label="Notes" className="col-span-2 block">
        <textarea name="notes" rows={2} maxLength={2000} defaultValue={d?.notes} className={`${inputClass} h-auto py-2`} />
      </Field>
    </div>
  );
}

function read(f: FormData) {
  const get = (k: string) => String(f.get(k) ?? "").trim();
  const date = (k: string) => get(k) || null;
  return {
    name: get("name"),
    phone: get("phone"),
    email: get("email"),
    home_base: get("home_base"),
    license_class: get("license_class"),
    license_expires_on: date("license_expires_on"),
    medical_expires_on: date("medical_expires_on"),
    hired_on: date("hired_on"),
    vehicle_id: get("vehicle_id") || null,
    notes: get("notes"),
  };
}

export function DriverFormButton({ driver, vehicles }: { driver?: Driver; vehicles: VehicleOption[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = read(new FormData(e.currentTarget));
    setError(null);
    start(async () => {
      const r = driver ? await updateDriverAction(driver.id, body) : await createDriverAction({ ...body, duty_status: "on_duty" });
      if (!r.ok) return setError(r.error);
      toast(driver ? "Driver updated" : `${body.name} added`);
      setOpen(false);
      if (!driver) router.push(`/drivers/${r.data.id}`);
    });
  };
  return (
    <>
      {driver ? (
        <Button onClick={() => setOpen(true)}>
          <Pencil size={16} /> Edit
        </Button>
      ) : (
        <Button variant="primary" onClick={() => setOpen(true)}>
          <Plus size={18} /> Add driver
        </Button>
      )}
      {open && (
        <Dialog title={driver ? `Edit ${driver.name}` : "Add driver"} onClose={() => setOpen(false)}>
          <form onSubmit={submit} className="space-y-4">
            {error && <Notice tone="bad">{error}</Notice>}
            <DriverFields d={driver} vehicles={vehicles} />
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={pending}>
                {pending ? "Saving…" : driver ? "Save" : "Add driver"}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
