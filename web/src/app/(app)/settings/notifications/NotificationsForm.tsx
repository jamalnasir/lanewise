"use client";

import clsx from "clsx";
import { Check, Info, Laptop, Lock, Mail, Moon, Send, Smartphone } from "lucide-react";
import { Fragment, useState, useTransition } from "react";

import { SettingsActions } from "@/components/settings/SettingsTopbar";
import { DefRow, IconTile, inlineInput, SettingsCard, SettingsHeader, Switch, TextButton } from "@/components/settings/ui";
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

function Tick({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={clsx(
        "inline-flex h-4 w-4 items-center justify-center rounded-[4px] border transition-colors disabled:cursor-not-allowed",
        on ? "border-brand bg-brand text-white" : "border-line-strong bg-white hover:border-brand",
      )}
    >
      {on && <Check size={11} strokeWidth={3} />}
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
    <>
      <SettingsActions>
        <Button className="h-10" disabled={pending} onClick={() => act(testNotificationAction)}>
          <Send size={15} /> Send test email
        </Button>
        <Button variant="primary" className="h-10" disabled={pending} onClick={() => act(() => saveNotificationPrefsAction(body()))}>
          <Check size={16} /> Save changes
        </Button>
      </SettingsActions>

      <SettingsHeader
        title="Notifications"
        subtitle="Choose what reaches you and where. Quiet hours and digests keep routine updates from drowning out what's urgent."
        badges={
          <>
            {quiet && (
              <Pill tone="neutral" icon={<Moon size={13} />}>
                Quiet hours {qs} to {qe}
              </Pill>
            )}
            {digest && <Pill tone="brand">Routine updates bundled</Pill>}
            {prefs.queued > 0 && <Pill tone="warn">{prefs.queued} waiting for the digest</Pill>}
          </>
        }
      />

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <SettingsCard
          title="What you get notified about"
          subtitle={`Your own settings · defaults follow your role (${roleName}) · emails go to ${prefs.email}`}
          action={
            <TextButton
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
            </TextButton>
          }
        >
          <div className="overflow-hidden rounded-2xl bg-white">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="eyebrow h-10 border-b border-line">
                  <th className="pl-4 font-medium">Event</th>
                  {CHANNELS.map((c) => (
                    <th key={c.id} className="w-[76px] text-center font-medium">
                      {c.label}
                      {!live.has(c.id) && <span className="block text-[10px] font-normal tracking-normal normal-case text-faint">not connected</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <Fragment key={g}>
                    <tr className="border-b border-line bg-panel/60">
                      <td colSpan={5} className="eyebrow h-8 px-4">
                        {g}
                      </td>
                    </tr>
                    {prefs.events
                      .filter((e) => e.group === g)
                      .map((e) => (
                        <tr key={e.id} className="border-b border-line last:border-0">
                          <td className="py-2.5 pl-4 leading-tight">
                            <p className="font-medium">{e.label}</p>
                            <p className="mt-0.5 text-[12px] text-muted">{e.description}</p>
                          </td>
                          {CHANNELS.map((c) => {
                            const available = live.has(c.id) && (c.id !== "in_app" || e.in_app_available);
                            const locked = c.id === "in_app" && e.in_app_locked;
                            return (
                              <td key={c.id} className="py-2.5 text-center">
                                {!available ? (
                                  <span className="text-faint">—</span>
                                ) : locked ? (
                                  <span className="inline-flex text-muted" title="Always on">
                                    <Lock size={14} aria-label={`${e.label} in app is always on`} />
                                  </span>
                                ) : (
                                  <Tick on={channels[e.id]?.[c.id] ?? false} label={`${e.label} by ${c.label}`} onChange={(v) => setCh(e.id, c.id, v)} />
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <p className="flex items-start gap-2 text-[12px] text-muted">
            <Info size={14} className="mt-px shrink-0" />
            Failed deliveries always email you, even during quiet hours. AI approval requests always show under the bell. You aren&apos;t emailed
            about changes you made yourself.
          </p>
        </SettingsCard>

        <div className="min-w-0 space-y-5">
          <SettingsCard title="Delivery rules">
            <div>
              <DefRow label="Quiet hours" hint={`Routine emails wait until morning (${prefs.time_zone.replace(/_/g, " ")}). Failed deliveries still come through.`}>
                <Switch on={quiet} onChange={setQuiet} label="Quiet hours" />
              </DefRow>
              {quiet && (
                <div className="flex items-center justify-end gap-2 pb-2.5 text-[13px]">
                  <input type="time" value={qs} onChange={(e) => setQs(e.target.value)} className={clsx(inlineInput, "w-[104px] bg-white")} aria-label="Quiet from" />
                  <span className="text-muted">to</span>
                  <input type="time" value={qe} onChange={(e) => setQe(e.target.value)} className={clsx(inlineInput, "w-[104px] bg-white")} aria-label="Quiet until" />
                </div>
              )}
              <DefRow label="Bundle routine updates" hint="One digest email every 2 hours instead of single alerts">
                <Switch on={digest} onChange={setDigest} label="Bundle routine updates" />
              </DefRow>
            </div>
          </SettingsCard>

          <SettingsCard title="Devices" subtitle="Where your alerts arrive">
            <ul>
              <li className="flex items-center gap-3 border-t border-line py-2.5">
                <IconTile>
                  <Mail size={15} />
                </IconTile>
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="truncate text-[13px] font-medium">{prefs.email}</p>
                  <p className="text-[12px] text-muted">Email · on</p>
                </div>
              </li>
              {sessions.slice(0, 4).map((s) => {
                const mobile = /iphone|android|ipad/i.test(s.user_agent);
                return (
                  <li key={s.id} className="flex items-center gap-3 border-t border-line py-2.5">
                    <IconTile>{mobile ? <Smartphone size={15} /> : <Laptop size={15} />}</IconTile>
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className="truncate text-[13px] font-medium">{deviceName(s.user_agent)}</p>
                      <p className="text-[12px] text-muted">In-app alerts · {s.current ? "this device" : `seen ${timeAgo(s.last_used_at, tz).toLowerCase()}`}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
            <p className="text-[12px] text-muted">Push and SMS arrive once the mobile apps and an SMS provider are connected.</p>
          </SettingsCard>

          {(digest || prefs.last_digest_at) && (
            <SettingsCard
              title={`Digest · ${prefs.queued} queued`}
              subtitle={
                prefs.last_digest_at
                  ? `Last sent ${fmtDateWith(prefs.last_digest_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`
                  : "Nothing sent yet"
              }
            >
              <p className="border-t border-line pt-3 text-[12px] text-muted">
                {digest
                  ? `${prefs.queued} routine update${prefs.queued === 1 ? "" : "s"} will go out together in the next digest.`
                  : "Bundling is off, so routine updates arrive one at a time."}
              </p>
            </SettingsCard>
          )}
        </div>
      </div>
    </>
  );
}
