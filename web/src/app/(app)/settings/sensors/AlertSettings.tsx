"use client";

import Link from "next/link";
import { useState, useTransition } from "react";

import { SettingsCard } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";
import type { SensorAlertSettingsT } from "@/lib/api";

import { saveSensorAlertsAction } from "./actions";

const field =
  "num h-10 w-24 rounded-xl border border-line bg-white px-3 text-right text-[13px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100";

/** When a sensor counts as offline and its battery as low. */
export function AlertSettings({ initial, canAdmin }: { initial: SensorAlertSettingsT; canAdmin: boolean }) {
  const [form, setForm] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [pending, start] = useTransition();
  const changed = form.offline_minutes !== saved.offline_minutes || form.low_battery_pct !== saved.low_battery_pct;
  const valid = form.offline_minutes >= 10 && form.offline_minutes <= 1440 && form.low_battery_pct >= 5 && form.low_battery_pct <= 50;

  return (
    <SettingsCard
      title="Alerts"
      subtitle={
        <>
          Shown on the sensor and the shipment&apos;s timeline, and emailed to people who chose Sensor alerts in{" "}
          <Link href="/settings/notifications" className="text-brand hover:underline">
            Notifications
          </Link>
          . Temperatures out of range alert as soon as they&apos;re read.
        </>
      }
      action={
        canAdmin && (
          <Button
            variant="primary"
            className="h-9"
            disabled={!changed || !valid || pending}
            onClick={() =>
              start(async () => {
                const r = await saveSensorAlertsAction(form);
                if (!r.ok) return toast("Couldn't save the alert settings", r.error);
                setSaved(r.data);
                toast("Sensor alerts saved");
              })
            }
          >
            {pending ? "Saving…" : "Save"}
          </Button>
        )
      }
    >
      <div className="grid gap-3 rounded-2xl bg-white p-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-[12.5px] font-medium text-ink-2">Offline after</span>
          <span className="flex items-center gap-2">
            <input
              type="number"
              min={10}
              max={1440}
              value={form.offline_minutes}
              disabled={!canAdmin}
              onChange={(e) => setForm({ ...form, offline_minutes: Number(e.target.value) })}
              aria-label="Minutes without a reading before a sensor is offline"
              className={field}
            />
            <span className="text-[13px] text-muted">minutes without a reading</span>
          </span>
          <span className="mt-1 block text-[12px] text-muted">Only on shipments that are on the road. 10 to 1,440 minutes.</span>
        </label>
        <label className="block">
          <span className="mb-1 block text-[12.5px] font-medium text-ink-2">Low battery at</span>
          <span className="flex items-center gap-2">
            <input
              type="number"
              min={5}
              max={50}
              value={form.low_battery_pct}
              disabled={!canAdmin}
              onChange={(e) => setForm({ ...form, low_battery_pct: Number(e.target.value) })}
              aria-label="Battery percentage that counts as low"
              className={field}
            />
            <span className="text-[13px] text-muted">% or less</span>
          </span>
          <span className="mt-1 block text-[12px] text-muted">Alerts once; again only after it&apos;s been charged. 5 to 50%.</span>
        </label>
      </div>
    </SettingsCard>
  );
}
