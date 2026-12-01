"use client";

import clsx from "clsx";
import { Laptop, Mail, Moon, Send, Smartphone } from "lucide-react";
import { useState, useTransition } from "react";

import { inputClass } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Button, Pill } from "@/components/ui";
import type { NotificationPrefs, NotificationPrefsIn, SessionInfo } from "@/lib/api";
import { deviceName } from "@/lib/events";
import { fmtDateWith, timeAgo } from "@/lib/format";

import { resetNotificationPrefsAction, saveNotificationPrefsAction, testNotificationAction } from "../actions";

const CHANNELS = [
  { id: "in_app", label: "In app" },
  { id: "email", label: "Email" },
  { id: "sms", label: "SMS" },
  { id: "push", label: "Push" },
] as const;
type Ch = (typeof CHANNELS)[number]["id"];

function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={clsx("relative h-6 w-10 shrink-0 rounded-full transition disabled:cursor-not-allowed", on ? "bg-brand" : "bg-line-strong", disabled && "opacity-45")}
    >
      <span className={clsx("absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all", on ? "left-[18px]" : "left-0.5")} />
    </button>
  );
}

export function NotificationsForm({ prefs, sessions, roleName }: { prefs: NotificationPrefs; sessions: SessionInfo[]; roleName: string }) {
  const tz = useTimeZone();
  const [channels, setChannels] = useState(prefs.channels);
  const [quiet, setQuiet] = useState(prefs.quiet_hours);
  const [qs, setQs] = useState(prefs.quiet_start);
  const [qe, setQe] = useState(prefs.quiet_end);
  const [digest, setDigest] = useState(prefs.digest);
  const [pending, start] = useTransition();
  const live = new Set(prefs.live_channels);
  const groups = [...new Set(prefs.events.map((e) => e.group))];

  const body = (): NotificationPrefsIn => ({ channels, quiet_hours: quiet, quiet_start: qs, quiet_end: qe, digest });
  const act = (fn: () => ReturnType<typeof testNotificationAction>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      toast(r.ok ? (r.message ?? "Done") : "Couldn't do that", r.ok ? undefined : r.error);
      if (r.ok) after?.();
    });
  const setCh = (event: string, ch: Ch, v: boolean) => setChannels((c) => ({ ...c, [event]: { ...c[event]!, [ch]: v } }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {quiet && (
            <Pill tone="neutral" icon={<Moon size={13} />}>
              Quiet hours {qs} to {qe}
            </Pill>
          )}
          {digest && <Pill tone="brand">Routine updates bundled every 2 hours</Pill>}
          {prefs.queued > 0 && <Pill tone="warn">{prefs.queued} update{prefs.queued === 1 ? "" : "s"} waiting for the next digest</Pill>}
        </div>
        <div className="flex gap-2">
          <Button size="sm" disabled={pending} onClick={() => act(testNotificationAction)}>
            <Send size={14} /> Send test email
          </Button>
          <Button size="sm" variant="primary" disabled={pending} onClick={() => act(() => saveNotificationPrefsAction(body()))}>
            Save changes
          </Button>
        </div>
      </div>

      <section className="rounded-3xl bg-panel p-6">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <p className="text-[16px] font-medium">What you get notified about</p>
            <p className="text-[13px] text-muted">
              Your own settings · defaults follow your role ({roleName}) · emails go to {prefs.email}
            </p>
          </div>
          <button
            className="text-[13.5px] font-medium text-brand hover:underline disabled:opacity-50"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await resetNotificationPrefsAction();
                toast(r.ok ? (r.message ?? "Reset") : "Couldn't reset", r.ok ? undefined : r.error);
                if (r.ok) window.location.reload();
              })
            }
          >
            Reset to role defaults
          </button>
        </div>
        <div className="overflow-hidden rounded-2xl bg-white">
          <table className="w-full text-left text-[14px]">
            <thead>
              <tr className="eyebrow border-b border-line">
                <th className="py-3 pl-4 font-medium">Event</th>
                {CHANNELS.map((c) => (
                  <th key={c.id} className="w-[90px] py-3 text-center font-medium">
                    {c.label}
                    {!live.has(c.id) && <span className="block text-[10.5px] font-normal tracking-normal normal-case text-faint">not connected</span>}
                  </th>
                ))}
              </tr>
            </thead>
            {groups.map((g) => (
              <tbody key={g}>
                <tr>
                  <td colSpan={5} className="bg-panel/60 px-4 py-2 text-[11.5px] font-semibold tracking-[0.08em] text-muted uppercase">
                    {g}
                  </td>
                </tr>
                {prefs.events
                  .filter((e) => e.group === g)
                  .map((e) => (
                    <tr key={e.id} className="border-b border-line last:border-0">
                      <td className="py-3 pl-4">
                        <p className="font-medium">{e.label}</p>
                        <p className="text-[12.5px] text-muted">{e.description}</p>
                      </td>
                      {CHANNELS.map((c) => {
                        const available = live.has(c.id) && (c.id !== "in_app" || e.in_app_available);
                        const locked = c.id === "in_app" && e.in_app_locked;
                        return (
                          <td key={c.id} className="py-3 text-center">
                            {available ? (
                              <span className="inline-flex justify-center">
                                <Toggle
                                  on={channels[e.id]?.[c.id] ?? false}
                                  disabled={locked}
                                  label={`${e.label} by ${c.label}`}
                                  onChange={(v) => setCh(e.id, c.id, v)}
                                />
                              </span>
                            ) : (
                              <span className="text-faint">—</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
              </tbody>
            ))}
          </table>
        </div>
        <p className="mt-3 text-[12.5px] text-muted">
          Failed deliveries always email you, even during quiet hours. AI approval requests always show under the bell. You
          aren&apos;t emailed about changes you made yourself.
        </p>
      </section>

      <div className="grid grid-cols-2 gap-5">
        <section className="rounded-3xl bg-panel p-6">
          <p className="mb-4 text-[16px] font-medium">Delivery rules</p>
          <div className="space-y-3">
            <div className="rounded-2xl bg-white p-4">
              <div className="flex items-center gap-3">
                <div className="flex-1">
                  <p className="font-medium">Quiet hours</p>
                  <p className="text-[13px] text-muted">Routine emails wait until the morning (company time, {prefs.time_zone.replace(/_/g, " ")}).</p>
                </div>
                <Toggle on={quiet} onChange={setQuiet} label="Quiet hours" />
              </div>
              {quiet && (
                <div className="mt-3 flex items-center gap-2">
                  <input type="time" value={qs} onChange={(e) => setQs(e.target.value)} className={clsx(inputClass, "h-10 text-[14px]")} aria-label="Quiet from" />
                  <span className="text-muted">to</span>
                  <input type="time" value={qe} onChange={(e) => setQe(e.target.value)} className={clsx(inputClass, "h-10 text-[14px]")} aria-label="Quiet until" />
                </div>
              )}
            </div>
            <div className="flex items-center gap-3 rounded-2xl bg-white p-4">
              <div className="flex-1">
                <p className="font-medium">Bundle routine updates</p>
                <p className="text-[13px] text-muted">One digest email every 2 hours instead of one email per update.</p>
              </div>
              <Toggle on={digest} onChange={setDigest} label="Bundle routine updates" />
            </div>
            {prefs.last_digest_at && (
              <p className="px-1 text-[12.5px] text-muted">
                Last digest {fmtDateWith(prefs.last_digest_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
              </p>
            )}
          </div>
        </section>

        <section className="rounded-3xl bg-panel p-6">
          <p className="mb-4 text-[16px] font-medium">Where you&apos;re signed in</p>
          <ul className="space-y-2">
            <li className="flex items-center gap-3 rounded-2xl bg-white p-3.5">
              <Mail size={18} className="text-brand" />
              <div className="flex-1">
                <p className="font-medium">{prefs.email}</p>
                <p className="text-[12.5px] text-muted">Email · on</p>
              </div>
            </li>
            {sessions.slice(0, 4).map((s) => {
              const mobile = /iphone|android|ipad/i.test(s.user_agent);
              return (
                <li key={s.id} className="flex items-center gap-3 rounded-2xl bg-white p-3.5">
                  {mobile ? <Smartphone size={18} className="text-muted" /> : <Laptop size={18} className="text-muted" />}
                  <div className="flex-1">
                    <p className="font-medium">{deviceName(s.user_agent)}</p>
                    <p className="text-[12.5px] text-muted">
                      In-app alerts · {s.current ? "this device" : `seen ${timeAgo(s.last_used_at, tz)}`}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 text-[12.5px] text-muted">Push and SMS arrive once the mobile apps and an SMS provider are connected.</p>
        </section>
      </div>
    </div>
  );
}
