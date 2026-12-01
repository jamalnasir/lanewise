"use client";

import { useState, useTransition } from "react";

import { toast } from "@/components/shell/Toaster";

import { assignShipmentAction } from "@/app/(app)/drivers/actions";

export type DriverOption = { id: string; name: string; note: string };

/** Pick a driver for an unassigned load; the driver's usual vehicle goes with them. */
export function AssignDriver({ shipmentId, drivers }: { shipmentId: string; drivers: DriverOption[] }) {
  const [driver, setDriver] = useState("");
  const [pending, start] = useTransition();
  if (drivers.length === 0) return <p className="text-[12px] text-muted">No drivers free to assign.</p>;
  return (
    <div className="flex items-center gap-2">
      <select
        value={driver}
        onChange={(e) => setDriver(e.target.value)}
        aria-label="Driver"
        className="h-[30px] min-w-0 flex-1 rounded-full border border-line-strong bg-white px-3 text-[12px]"
      >
        <option value="">Choose a driver…</option>
        {drivers.map((d) => (
          <option key={d.id} value={d.id}>
            {d.name} · {d.note}
          </option>
        ))}
      </select>
      <button
        type="button"
        disabled={!driver || pending}
        onClick={() =>
          start(async () => {
            const r = await assignShipmentAction(shipmentId, driver);
            toast(r.ok ? "Driver assigned" : "Couldn't assign", r.ok ? undefined : r.error);
          })
        }
        className="flex h-[30px] shrink-0 items-center rounded-full bg-brand px-3 text-[12px] font-medium text-white hover:bg-brand-600 disabled:opacity-40"
      >
        {pending ? "Assigning…" : "Assign"}
      </button>
    </div>
  );
}
