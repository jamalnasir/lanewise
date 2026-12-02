"use client";

import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";

import { assignShipmentAction, removeDriverAction, removeVehicleAction, updateDriverAction, updateVehicleAction } from "@/app/(app)/drivers/actions";

import { Dialog, Field } from "./DriverForm";

export function DutyStatusSelect({ driverId, value }: { driverId: string; value: string }) {
  const [pending, start] = useTransition();
  return (
    <select
      aria-label="Duty status"
      value={value}
      disabled={pending}
      onChange={(e) =>
        start(async () => {
          const r = await updateDriverAction(driverId, { duty_status: e.target.value as "on_duty" | "on_break" | "off_duty" });
          toast(r.ok ? "Duty status updated" : "Couldn't update", r.ok ? undefined : r.error);
        })
      }
      className="h-11 rounded-full border border-line-strong bg-white px-4 text-[13px] font-medium"
    >
      <option value="on_duty">On duty</option>
      <option value="on_break">On break</option>
      <option value="off_duty">Off duty</option>
    </select>
  );
}

export function VehicleStatusSelect({ vehicleId, value }: { vehicleId: string; value: string }) {
  const [pending, start] = useTransition();
  return (
    <select
      aria-label="Vehicle status"
      value={value}
      disabled={pending}
      onChange={(e) =>
        start(async () => {
          const r = await updateVehicleAction(vehicleId, { status: e.target.value as "in_service" | "in_shop" | "out_of_service" });
          toast(r.ok ? "Vehicle status updated" : "Couldn't update", r.ok ? undefined : r.error);
        })
      }
      className="h-11 rounded-full border border-line-strong bg-white px-4 text-[13px] font-medium"
    >
      <option value="in_service">In service</option>
      <option value="in_shop">In shop</option>
      <option value="out_of_service">Out of service</option>
    </select>
  );
}

type Open = { id: string; number: string; lane: string; pickup: string };

/** Pick an unassigned shipment for this driver; their usual vehicle goes with them. */
export function AssignLoadButton({ driverId, driverName, open, variant = "primary" }: { driverId: string; driverName: string; open: Open[]; variant?: "primary" | "dark" }) {
  const router = useRouter();
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <Button variant={variant} onClick={() => setShow(true)}>
        <Plus size={17} /> Assign load
      </Button>
      {show && (
        <Dialog title={`Assign a load to ${driverName}`} onClose={() => setShow(false)}>
          {error && <Notice tone="bad">{error}</Notice>}
          {open.length === 0 ? (
            <p className="text-[13px] text-muted">There are no booked shipments without a driver.</p>
          ) : (
            <ul className="max-h-[420px] divide-y divide-line overflow-y-auto rounded-2xl bg-panel">
              {open.map((s) => (
                <li key={s.id} className="flex items-center gap-3 px-4 py-3">
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block font-mono text-[13px] font-medium">{s.number}</span>
                    <span className="text-[12px] text-muted">
                      {s.lane} · pickup {s.pickup}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    disabled={pending}
                    onClick={() =>
                      start(async () => {
                        const r = await assignShipmentAction(s.id, driverId);
                        if (!r.ok) return setError(r.error);
                        toast(`${s.number} assigned to ${driverName}`);
                        setShow(false);
                        router.refresh();
                      })
                    }
                  >
                    Assign
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Dialog>
      )}
    </>
  );
}

export function RemoveButton({ kind, id, name }: { kind: "driver" | "vehicle"; id: string; name: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      variant="ghost"
      className="text-bad hover:bg-bad-bg"
      disabled={pending}
      onClick={() => {
        if (!confirm(`Remove ${name}? Past shipments keep their record.`)) return;
        start(async () => {
          const r = kind === "driver" ? await removeDriverAction(id) : await removeVehicleAction(id);
          if (!r.ok) return toast("Couldn't remove", r.error);
          toast(`${name} removed`);
          router.push(kind === "driver" ? "/drivers" : "/vehicles");
        });
      }}
    >
      <Trash2 size={16} /> Remove
    </Button>
  );
}

/** On a shipment: choose its driver and vehicle. */
export function AssignmentEditor({
  shipmentId,
  driverId,
  vehicleId,
  drivers,
  vehicles,
}: {
  shipmentId: string;
  driverId: string | null;
  vehicleId: string | null;
  drivers: { id: string; name: string; status: string; vehicle_id: string | null }[];
  vehicles: { id: string; label: string; available: boolean }[];
}) {
  const [driver, setDriver] = useState(driverId ?? "");
  const [vehicle, setVehicle] = useState(vehicleId ?? "");
  const [pending, start] = useTransition();
  const changed = driver !== (driverId ?? "") || vehicle !== (vehicleId ?? "");
  return (
    <div className="space-y-3">
      <Field label="Driver">
        <select
          value={driver}
          onChange={(e) => {
            setDriver(e.target.value);
            const d = drivers.find((x) => x.id === e.target.value);
            if (d?.vehicle_id) setVehicle(d.vehicle_id);
          }}
          className={inputClass}
        >
          <option value="">Unassigned</option>
          {drivers.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name} · {d.status.replace("_", " ")}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Vehicle">
        <select value={vehicle} onChange={(e) => setVehicle(e.target.value)} className={inputClass}>
          <option value="">None</option>
          {vehicles.map((v) => (
            <option key={v.id} value={v.id} disabled={!v.available}>
              {v.label}
              {v.available ? "" : " (not in service)"}
            </option>
          ))}
        </select>
      </Field>
      {changed && (
        <Button
          variant="primary"
          size="sm"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await assignShipmentAction(shipmentId, driver || null, vehicle || null);
              toast(r.ok ? "Assignment saved" : "Couldn't assign", r.ok ? undefined : r.error);
            })
          }
        >
          {pending ? "Saving…" : "Save assignment"}
        </Button>
      )}
    </div>
  );
}
