"use client";

import { Send } from "lucide-react";
import { useState, useTransition, type FormEvent } from "react";

import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";
import type { DocumentIn } from "@/lib/api";
import { DOC_KINDS } from "@/lib/documents";

import { driverShipmentsAction, requestDocumentAction } from "@/app/(app)/documents/actions";

import { Dialog, Field } from "./DriverForm";

const KINDS = ["proof_of_delivery", "bill_of_lading", "receipt", "photo", "driver_document", "vehicle_document", "other"] as const;

/** Ask a driver for a missing document. It's listed as "Missing" until the file is uploaded,
 *  and the driver gets an email in Communication unless that's switched off. */
export function RequestDocumentButton({ drivers }: { drivers: { id: string; name: string; email: string }[] }) {
  const [open, setOpen] = useState(false);
  const [driverId, setDriverId] = useState("");
  const [loads, setLoads] = useState<{ id: string; label: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const driver = drivers.find((d) => d.id === driverId);

  const pickDriver = (id: string) => {
    setDriverId(id);
    setLoads([]);
    if (id) start(async () => setLoads(await driverShipmentsAction(id)));
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (!driverId) return setError("Choose a driver");
    setError(null);
    start(async () => {
      const r = await requestDocumentAction({
        kind: String(f.get("kind")) as DocumentIn["kind"],
        driver_id: driverId,
        shipment_id: String(f.get("shipment_id") ?? "") || null,
        message: String(f.get("message") ?? ""),
        email_driver: f.get("email_driver") === "on",
      });
      if (!r.ok) return setError(r.error);
      toast(r.emailed ? `Asked ${driver?.name ?? "the driver"} by email` : "Request recorded", r.note || "It shows as Missing until it's uploaded.");
      setOpen(false);
      setDriverId("");
    });
  };

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Send size={16} /> Request from driver
      </Button>
      {open && (
        <Dialog title="Request a document from a driver" onClose={() => setOpen(false)}>
          <form onSubmit={submit} className="space-y-4">
            {error && <Notice tone="bad">{error}</Notice>}
            <div className="grid grid-cols-2 gap-4">
              <Field label="Driver">
                <select value={driverId} onChange={(e) => pickDriver(e.target.value)} className={inputClass} required>
                  <option value="">Choose…</option>
                  {drivers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Document">
                <select name="kind" defaultValue="proof_of_delivery" className={inputClass}>
                  {KINDS.map((k) => (
                    <option key={k} value={k}>
                      {DOC_KINDS[k]}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Field label="For shipment (optional)">
              <select name="shipment_id" defaultValue="" className={inputClass} disabled={!driverId}>
                <option value="">{driverId ? (loads.length ? "Not for a shipment" : pending ? "Loading…" : "No shipments for this driver") : "Choose a driver first"}</option>
                {loads.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Message (optional; a short note is written for you)">
              <textarea name="message" rows={3} maxLength={2000} className={`${inputClass} h-auto py-2`} />
            </Field>
            <label className="flex items-center gap-2 text-[13px]">
              <input type="checkbox" name="email_driver" defaultChecked disabled={!!driver && !driver.email} />
              {driver && !driver.email ? `${driver.name} has no email address; the request is only recorded` : "Email the driver (shows in Communication)"}
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={pending}>
                {pending ? "Sending…" : "Request"}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
