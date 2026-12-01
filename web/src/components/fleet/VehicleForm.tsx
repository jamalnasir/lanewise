"use client";

import { Pencil, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";

import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";
import type { Vehicle } from "@/lib/api";

import { createVehicleAction, updateVehicleAction } from "@/app/(app)/drivers/actions";

import { Dialog, Field } from "./DriverForm";

const KINDS = ["Day cab", "Sleeper tractor", "Box truck 26'", "Box truck 24'", "Reefer 53'", "Dry van 53'", "Sprinter van", "Flatbed"];

export function VehicleFormButton({ vehicle }: { vehicle?: Vehicle }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const v = vehicle;
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const get = (k: string) => String(f.get(k) ?? "").trim();
    const num = (k: string) => (get(k) ? Number(get(k)) : null);
    const body = {
      kind: get("kind"),
      make: get("make"),
      model: get("model"),
      year: num("year"),
      plate: get("plate").toUpperCase(),
      vin: get("vin").toUpperCase(),
      capacity_pallets: num("capacity_pallets"),
      odometer_mi: num("odometer_mi") ?? 0,
      fuel_pct: num("fuel_pct"),
      next_service_on: get("next_service_on") || null,
      next_service_mi: num("next_service_mi"),
      home_base: get("home_base"),
      notes: get("notes"),
    };
    setError(null);
    start(async () => {
      const r = v ? await updateVehicleAction(v.id, body) : await createVehicleAction({ ...body, code: get("code"), status: "in_service" });
      if (!r.ok) return setError(r.error);
      toast(v ? "Vehicle updated" : `${r.data.code} added`);
      setOpen(false);
      if (!v) router.push(`/vehicles/${r.data.id}`);
    });
  };
  return (
    <>
      {v ? (
        <Button onClick={() => setOpen(true)}>
          <Pencil size={16} /> Edit
        </Button>
      ) : (
        <Button variant="primary" onClick={() => setOpen(true)}>
          <Plus size={18} /> Add vehicle
        </Button>
      )}
      {open && (
        <Dialog title={v ? `Edit ${v.code}` : "Add vehicle"} onClose={() => setOpen(false)} wide>
          <form onSubmit={submit} className="space-y-4">
            {error && <Notice tone="bad">{error}</Notice>}
            <div className="grid grid-cols-3 gap-4">
              {!v && (
                <Field label="Fleet number">
                  <input name="code" maxLength={20} placeholder="Leave empty for next V-number" className={`${inputClass} uppercase`} />
                </Field>
              )}
              <Field label="Type">
                <input name="kind" list="vehicle-kinds" maxLength={60} defaultValue={v?.kind} className={inputClass} />
                <datalist id="vehicle-kinds">
                  {KINDS.map((k) => (
                    <option key={k} value={k} />
                  ))}
                </datalist>
              </Field>
              <Field label="Capacity (pallets)">
                <input name="capacity_pallets" type="number" min={0} max={100} defaultValue={v?.capacity_pallets ?? ""} className={inputClass} />
              </Field>
              <Field label="Make">
                <input name="make" maxLength={60} defaultValue={v?.make} className={inputClass} />
              </Field>
              <Field label="Model">
                <input name="model" maxLength={60} defaultValue={v?.model} className={inputClass} />
              </Field>
              <Field label="Year">
                <input name="year" type="number" min={1980} max={2100} defaultValue={v?.year ?? ""} className={inputClass} />
              </Field>
              <Field label="Plate">
                <input name="plate" maxLength={20} defaultValue={v?.plate} className={`${inputClass} uppercase`} />
              </Field>
              <Field label="VIN">
                <input name="vin" maxLength={17} defaultValue={v?.vin} className={`${inputClass} font-mono uppercase`} />
              </Field>
              <Field label="Home base">
                <input name="home_base" maxLength={120} defaultValue={v?.home_base} className={inputClass} />
              </Field>
              <Field label="Odometer (mi)">
                <input name="odometer_mi" type="number" min={0} defaultValue={v?.odometer_mi ?? 0} className={inputClass} />
              </Field>
              <Field label="Fuel (%)">
                <input name="fuel_pct" type="number" min={0} max={100} defaultValue={v?.fuel_pct ?? ""} className={inputClass} />
              </Field>
              <Field label="Next service date">
                <input name="next_service_on" type="date" defaultValue={v?.next_service_on ?? ""} className={inputClass} />
              </Field>
              <Field label="Next service at (mi)">
                <input name="next_service_mi" type="number" min={0} defaultValue={v?.next_service_mi ?? ""} className={inputClass} />
              </Field>
              <Field label="Notes" className="col-span-2 block">
                <input name="notes" maxLength={2000} defaultValue={v?.notes} className={inputClass} />
              </Field>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={pending}>
                {pending ? "Saving…" : v ? "Save" : "Add vehicle"}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
