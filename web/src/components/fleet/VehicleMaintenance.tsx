"use client";

import { CalendarPlus, Fuel, Trash2, UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";

import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";
import type { FuelEntry, ServiceIn } from "@/lib/api";
import { SAME_VISIT_ITEMS, SERVICE_KINDS } from "@/lib/fleet";

import {
  addFuelAction,
  cancelServiceAction,
  completeServiceAction,
  deleteFuelAction,
  scheduleServiceAction,
  setVehicleDriverAction,
} from "@/app/(app)/vehicles/actions";

import { Dialog, Field } from "./DriverForm";
import { fieldClass, FormField } from "./FleetUI";

const OTHER = "__other__";

/** Local "YYYY-MM-DD" for a date input. */
function localDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function ScheduleServiceButton({
  vehicleId,
  vehicleCode,
  shops,
  hasDriver,
  defaultShop,
  variant = "outline",
}: {
  vehicleId: string;
  vehicleCode: string;
  shops: string[];
  hasDriver: boolean;
  defaultShop: string;
  variant?: "outline" | "primary";
}) {
  const [open, setOpen] = useState(false);
  const [shop, setShop] = useState(shops.includes(defaultShop) ? defaultShop : (shops[0] ?? OTHER));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [tomorrow] = useState(() => localDay(new Date(Date.now() + 86_400_000)));
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const get = (k: string) => String(f.get(k) ?? "").trim();
    const shopName = shop === OTHER ? get("shop_other") : shop;
    // The browser's local date and time, sent as an absolute instant.
    const when = new Date(`${get("date")}T${get("time") || "08:00"}`);
    if (Number.isNaN(when.getTime())) return setError("Pick a date and time.");
    const body: ServiceIn = {
      kind: get("kind") as ServiceIn["kind"],
      title: "",
      scheduled_for: when.toISOString(),
      shop: shopName,
      extra_items: f.getAll("extra").map(String),
      notes: get("notes"),
      notify_driver: f.get("notify") === "on",
      mark_in_shop: f.get("in_shop") === "on",
    };
    setError(null);
    start(async () => {
      const r = await scheduleServiceAction(vehicleId, body);
      if (!r.ok) return setError(r.error);
      toast(
        `${r.data.title} booked for ${vehicleCode}`,
        r.data.notified_driver
          ? `The driver was emailed at ${r.data.notified_driver}.`
          : body.notify_driver
            ? "The driver has no email address, so no one was notified."
            : undefined,
      );
      setOpen(false);
    });
  };
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}>
        <CalendarPlus size={16} /> Schedule service
      </Button>
      {open && (
        <Dialog title={`Schedule service · ${vehicleCode}`} onClose={() => setOpen(false)} wide>
          <form onSubmit={submit} className="space-y-4">
            {error && <Notice tone="bad">{error}</Notice>}
            <div className="grid grid-cols-2 gap-4">
              <Field label="Service type">
                <select name="kind" defaultValue="pm_a" className={inputClass}>
                  {Object.entries(SERVICE_KINDS).map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Shop">
                <select value={shop} onChange={(e) => setShop(e.target.value)} className={inputClass}>
                  {shops.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                  <option value={OTHER}>Other…</option>
                </select>
              </Field>
              {shop === OTHER && (
                <Field label="Shop name" className="col-span-2 block">
                  <input name="shop_other" required maxLength={120} placeholder="e.g. Rush Truck Center · Oakland" className={inputClass} />
                </Field>
              )}
              <Field label="Date">
                <input name="date" type="date" required defaultValue={tomorrow} className={inputClass} />
              </Field>
              <Field label="Time">
                <input name="time" type="time" required defaultValue="08:00" className={inputClass} />
              </Field>
            </div>
            <fieldset>
              <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">Do at the same visit</legend>
              <div className="grid grid-cols-2 gap-2">
                {SAME_VISIT_ITEMS.map((item) => (
                  <label key={item} className="flex items-center gap-2.5 rounded-xl bg-panel px-3 py-2.5 text-[13px]">
                    <input type="checkbox" name="extra" value={item} className="h-4 w-4 accent-brand" /> {item}
                  </label>
                ))}
              </div>
            </fieldset>
            <Field label="Notes">
              <textarea name="notes" rows={2} maxLength={2000} className={`${inputClass} h-auto py-2`} />
            </Field>
            <div className="space-y-2 text-[13px]">
              <label className="flex items-center gap-2.5">
                <input type="checkbox" name="notify" disabled={!hasDriver} className="h-4 w-4 accent-brand" />
                Notify the driver by email {!hasDriver && <span className="text-muted">(no regular driver)</span>}
              </label>
              <label className="flex items-center gap-2.5">
                <input type="checkbox" name="in_shop" className="h-4 w-4 accent-brand" />
                Mark in shop now <span className="text-muted">(back in service when the visit is completed or cancelled)</span>
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={pending}>
                {pending ? "Booking…" : "Book"}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

export function ReassignDriverButton({
  vehicleId,
  current,
  drivers,
}: {
  vehicleId: string;
  current: string | null;
  drivers: { id: string; name: string; code: string; vehicle: string | null }[];
}) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState(current ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const picked = drivers.find((d) => d.id === choice);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <UserRound size={16} /> Reassign driver
      </Button>
      {open && (
        <Dialog title="Reassign driver" onClose={() => setOpen(false)}>
          {error && <Notice tone="bad">{error}</Notice>}
          <Field label="Regular driver">
            <select value={choice} onChange={(e) => setChoice(e.target.value)} className={inputClass}>
              <option value="">No regular driver</option>
              {drivers.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} · {d.code}
                  {d.vehicle ? ` (now ${d.vehicle})` : ""}
                </option>
              ))}
            </select>
          </Field>
          <p className="mt-3 text-[12px] text-muted">
            {picked?.vehicle ? `${picked.name} moves off ${picked.vehicle}. ` : ""}
            Anyone else who drove this vehicle regularly is unassigned from it.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={pending || choice === (current ?? "")}
              onClick={() =>
                start(async () => {
                  const r = await setVehicleDriverAction(vehicleId, choice || null);
                  if (!r.ok) return setError(r.error);
                  toast(r.data.driver ? `${r.data.driver.name} now drives this vehicle` : "Driver removed");
                  setOpen(false);
                })
              }
            >
              {pending ? "Saving…" : "Save"}
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

/** Complete / cancel buttons on a scheduled service visit. */
export function ServiceActions({ vehicleId, recordId, title, odometer }: { vehicleId: string; recordId: string; title: string; odometer: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [today] = useState(() => localDay(new Date()));
  const complete = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const n = (k: string) => (String(f.get(k) ?? "").trim() === "" ? null : Number(f.get(k)));
    setError(null);
    start(async () => {
      const r = await completeServiceAction(vehicleId, recordId, {
        odometer_mi: n("odometer_mi"),
        cost: n("cost"),
        completed_on: String(f.get("completed_on") || "") || null,
      });
      if (!r.ok) return setError(r.error);
      toast(`${title} completed`);
      setOpen(false);
      router.refresh();
    });
  };
  return (
    <span className="flex shrink-0 gap-1.5">
      <Button size="sm" onClick={() => setOpen(true)} disabled={pending}>
        Complete
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={pending}
        onClick={() => {
          if (!confirm(`Cancel ${title}?`)) return;
          start(async () => {
            const r = await cancelServiceAction(vehicleId, recordId);
            toast(r.ok ? `${title} cancelled` : "Couldn't cancel", r.ok ? undefined : r.error);
            router.refresh();
          });
        }}
      >
        Cancel
      </Button>
      {open && (
        <Dialog title={`Complete ${title}`} onClose={() => setOpen(false)}>
          <form onSubmit={complete} className="space-y-4">
            {error && <Notice tone="bad">{error}</Notice>}
            <div className="grid grid-cols-3 gap-3">
              <Field label="Done on">
                <input name="completed_on" type="date" defaultValue={today} className={inputClass} />
              </Field>
              <Field label="Odometer (mi)">
                <input name="odometer_mi" type="number" min={0} defaultValue={odometer || ""} className={inputClass} />
              </Field>
              <Field label="Cost ($)">
                <input name="cost" type="number" min={0} step="0.01" className={inputClass} />
              </Field>
            </div>
            <p className="text-[12px] text-muted">A PM sets the next service mileage from this reading and the vehicle&apos;s PM interval.</p>
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setOpen(false)}>
                Back
              </Button>
              <Button type="submit" variant="primary" disabled={pending}>
                {pending ? "Saving…" : "Mark done"}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </span>
  );
}

export function AddFuelForm({ vehicleId, odometer }: { vehicleId: string; odometer: number }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [today] = useState(() => localDay(new Date()));
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const get = (k: string) => String(f.get(k) ?? "").trim();
    setError(null);
    start(async () => {
      const r = await addFuelAction(vehicleId, {
        filled_on: get("filled_on"),
        gallons: Number(get("gallons")),
        cost: get("cost") ? Number(get("cost")) : null,
        odometer_mi: get("odometer_mi") ? Number(get("odometer_mi")) : null,
        location: get("location"),
      });
      if (!r.ok) return setError(r.error);
      toast("Fill logged");
      form.reset();
    });
  };
  return (
    <form onSubmit={submit} className="space-y-2">
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="grid grid-cols-[1.1fr_0.8fr_0.8fr_1fr_1.3fr_auto] items-end gap-2">
        <FormField label="Date">
          <input name="filled_on" type="date" required defaultValue={today} className={fieldClass} />
        </FormField>
        <FormField label="Gallons">
          <input name="gallons" type="number" required min={0.1} step="0.1" className={fieldClass} />
        </FormField>
        <FormField label="Cost ($)">
          <input name="cost" type="number" min={0} step="0.01" className={fieldClass} />
        </FormField>
        <FormField label="Odometer">
          <input name="odometer_mi" type="number" min={0} placeholder={String(odometer)} className={fieldClass} />
        </FormField>
        <FormField label="Location">
          <input name="location" maxLength={120} className={fieldClass} />
        </FormField>
        <Button type="submit" variant="primary" disabled={pending} className="h-10">
          <Fuel size={16} /> {pending ? "…" : "Add"}
        </Button>
      </div>
    </form>
  );
}

export function DeleteFuelButton({ vehicleId, fill }: { vehicleId: string; fill: FuelEntry }) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      aria-label="Delete fill"
      disabled={pending}
      className="rounded-full p-1.5 text-muted hover:bg-bad-bg hover:text-bad"
      onClick={() => {
        if (!confirm(`Delete the ${fill.filled_on} fill?`)) return;
        start(async () => {
          const r = await deleteFuelAction(vehicleId, fill.id);
          toast(r.ok ? "Fill deleted" : "Couldn't delete", r.ok ? undefined : r.error);
        });
      }}
    >
      <Trash2 size={14} />
    </button>
  );
}
