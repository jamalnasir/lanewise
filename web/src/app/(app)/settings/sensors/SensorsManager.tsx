"use client";

import { BatteryLow, Check, Copy, Plus, RefreshCw, Thermometer, Trash2, Unlink, WifiOff } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";

import { SettingsCard, SettingsHeader, tableFrame, theadRow } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Button, Pill } from "@/components/ui";
import type { DeviceT, SensorAlertSettingsT } from "@/lib/api";
import { timeAgo } from "@/lib/format";

import { addDeviceAction, assignDeviceAction, retireDeviceAction, rotateDeviceKeyAction } from "./actions";
import { AlertSettings } from "./AlertSettings";
import { DeviceHealth } from "./DeviceHealth";

const field = "h-10 w-full rounded-xl border border-line bg-white px-3 text-[13px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100";

/** A device key shown once, with a copy button. */
function KeyOnce({ name, secret, onDone }: { name: string; secret: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="rounded-2xl border border-brand-200 bg-brand-50 p-4">
      <p className="text-[13px] font-medium">Key for {name}</p>
      <p className="mt-0.5 text-[12px] text-muted">
        Put it in the device or gateway settings now. It won&apos;t be shown again. It can only send readings.
      </p>
      <div className="mt-3 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg bg-white px-3 py-2 font-mono text-[12px]">{secret}</code>
        <button
          type="button"
          onClick={async () => {
            await navigator.clipboard.writeText(secret).catch(() => undefined);
            setCopied(true);
          }}
          className="flex h-9 items-center gap-1.5 rounded-full border border-line-strong bg-white px-3 text-[12px] font-medium hover:bg-panel"
        >
          {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" onClick={onDone} className="h-9 rounded-full bg-ink px-3 text-[12px] font-medium text-white">
          Done
        </button>
      </div>
    </div>
  );
}

export function SensorsManager({
  devices,
  alerts,
  canAdmin,
  canOperate,
}: {
  devices: DeviceT[];
  alerts: SensorAlertSettingsT;
  canAdmin: boolean;
  canOperate: boolean;
}) {
  const tz = useTimeZone();
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: "", serial: "", model: "" });
  const [shown, setShown] = useState<{ name: string; key: string } | null>(null);
  const [pending, start] = useTransition();
  const riding = devices.filter((d) => d.shipment_id).length;
  const offline = devices.filter((d) => d.offline_since).length;
  const low = devices.filter((d) => d.low_battery).length;

  return (
    <>
      <SettingsHeader
        title="Sensors"
        subtitle="Temperature loggers and trackers that ride with shipments. Each sends its readings with its own key; readings outside a shipment's temperature range raise an exception at once."
        badges={
          <>
            <Pill tone="neutral" icon={<Thermometer size={13} />}>
              {devices.length} device{devices.length === 1 ? "" : "s"}
            </Pill>
            {riding > 0 && <Pill tone="ok">{riding} on a shipment</Pill>}
            {offline > 0 && (
              <Pill tone="bad" icon={<WifiOff size={13} />}>
                {offline} offline
              </Pill>
            )}
            {low > 0 && (
              <Pill tone="warn" icon={<BatteryLow size={13} />}>
                {low} low battery
              </Pill>
            )}
          </>
        }
      />
      <div className="space-y-5">
        <SettingsCard
          title="Devices"
          subtitle={
            <>
              Devices post to <code className="font-mono">POST /v1/iot/readings</code> with{" "}
              <code className="font-mono">Authorization: Bearer lwd_…</code>. Put a device on a shipment from the shipment&apos;s page.{" "}
              <Link href="/developers/reference#iot" className="text-brand hover:underline">
                Reference
              </Link>
            </>
          }
          action={
            canAdmin &&
            !adding && (
              <Button variant="primary" className="h-9" onClick={() => setAdding(true)}>
                <Plus size={15} /> Add device
              </Button>
            )
          }
        >
          {shown && <KeyOnce name={shown.name} secret={shown.key} onDone={() => setShown(null)} />}
          {adding && (
            <form
              className="flex flex-wrap items-end gap-3 rounded-2xl bg-white p-4"
              onSubmit={(e) => {
                e.preventDefault();
                start(async () => {
                  const r = await addDeviceAction(form);
                  if (!r.ok) return toast("Couldn't add the device", r.error);
                  setShown({ name: r.data.name, key: r.data.key });
                  setAdding(false);
                  setForm({ name: "", serial: "", model: "" });
                });
              }}
            >
              <label className="min-w-[200px] flex-1">
                <span className="mb-1 block text-[12px] text-muted">Name</span>
                <input
                  required
                  maxLength={120}
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Reefer 12 logger"
                  className={field}
                />
              </label>
              <label className="w-44">
                <span className="mb-1 block text-[12px] text-muted">Serial number</span>
                <input maxLength={80} value={form.serial} onChange={(e) => setForm({ ...form, serial: e.target.value })} className={field} />
              </label>
              <label className="w-52">
                <span className="mb-1 block text-[12px] text-muted">Make and model</span>
                <input maxLength={80} value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} className={field} />
              </label>
              <Button type="button" className="h-10" onClick={() => setAdding(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" className="h-10" disabled={pending || !form.name.trim()}>
                Add
              </Button>
            </form>
          )}
          {devices.length === 0 ? (
            <p className="rounded-2xl bg-white p-5 text-[13px] text-muted">No devices yet.{canAdmin ? " Add one to get its key." : ""}</p>
          ) : (
            <div className={`${tableFrame} overflow-x-auto`}>
              <table className="w-full min-w-[680px] text-left text-[13px]">
                <thead>
                  <tr className={theadRow}>
                    <th className="px-4 font-normal">Device</th>
                    <th className="px-4 font-normal">Key</th>
                    <th className="px-4 font-normal">On shipment</th>
                    <th className="px-4 font-normal">Last reading</th>
                    <th className="px-4" />
                  </tr>
                </thead>
                <tbody>
                  {devices.map((d) => (
                    <tr key={d.id} className="border-t border-line first:border-t-0">
                      <td className="px-4 py-3">
                        <p className="flex flex-wrap items-center gap-2 font-medium">
                          {d.name} <DeviceHealth device={d} />
                        </p>
                        {(d.model || d.serial) && <p className="text-[12px] text-muted">{[d.model, d.serial].filter(Boolean).join(" · ")}</p>}
                      </td>
                      <td className="px-4 py-3 font-mono text-[12px] text-ink-2">{d.key_prefix}…</td>
                      <td className="px-4 py-3">
                        {d.shipment_id ? (
                          <span className="flex items-center gap-2">
                            <Link href={`/shipments/${d.shipment_id}`} className="font-medium text-brand hover:underline">
                              {d.shipment_number}
                            </Link>
                            {canOperate && (
                              <button
                                type="button"
                                title="Take off this shipment"
                                aria-label={`Take ${d.name} off ${d.shipment_number}`}
                                disabled={pending}
                                className="rounded-full p-1 text-muted hover:bg-panel hover:text-ink"
                                onClick={() =>
                                  start(async () => {
                                    const r = await assignDeviceAction(d.id, null);
                                    if (!r.ok) return toast("Couldn't take it off", r.error);
                                    toast(`${d.name} taken off ${d.shipment_number}`);
                                  })
                                }
                              >
                                <Unlink size={14} />
                              </button>
                            )}
                          </span>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {d.last_seen_at ? (
                          <span className="flex flex-wrap items-center gap-x-2">
                            {d.last_temperature_c != null && <span className="num font-medium">{Number(d.last_temperature_c).toFixed(1)} °C</span>}
                            <span className="text-[12px] text-muted">{timeAgo(d.last_seen_at, tz)}</span>
                            {d.last_battery_pct != null && !d.low_battery && (
                              <span className="num text-[12px] text-muted">{d.last_battery_pct}%</span>
                            )}
                          </span>
                        ) : (
                          <span className="text-muted">Nothing received yet</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {canAdmin && (
                          <span className="flex justify-end gap-1">
                            <button
                              type="button"
                              title="New key"
                              aria-label={`New key for ${d.name}`}
                              disabled={pending}
                              className="rounded-full p-1.5 text-muted hover:bg-panel hover:text-ink"
                              onClick={() =>
                                confirm(`Give ${d.name} a new key? The old one stops working at once.`) &&
                                start(async () => {
                                  const r = await rotateDeviceKeyAction(d.id);
                                  if (!r.ok) return toast("Couldn't make a new key", r.error);
                                  setShown({ name: d.name, key: r.data.key });
                                })
                              }
                            >
                              <RefreshCw size={15} />
                            </button>
                            <button
                              type="button"
                              title="Retire"
                              aria-label={`Retire ${d.name}`}
                              disabled={pending}
                              className="rounded-full p-1.5 text-muted hover:bg-bad-bg hover:text-bad"
                              onClick={() =>
                                confirm(`Retire ${d.name}? Its key stops working; readings it already sent stay with their shipments.`) &&
                                start(async () => {
                                  const r = await retireDeviceAction(d.id);
                                  if (!r.ok) return toast("Couldn't retire it", r.error);
                                  toast(`${d.name} retired`);
                                })
                              }
                            >
                              <Trash2 size={15} />
                            </button>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SettingsCard>
        <AlertSettings initial={alerts} canAdmin={canAdmin} />
      </div>
    </>
  );
}
