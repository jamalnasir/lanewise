"use client";

import { Laptop, Smartphone } from "lucide-react";
import { useState, useTransition } from "react";

import { useTimeZone } from "@/components/TimeZone";
import { timeAgo } from "@/lib/format";
import type { PortalDevice } from "@/lib/portal";

import { portalSignOutDeviceAction, portalSignOutOthersAction } from "../../actions";

const MOBILE = /iPhone|iPad|Android/;

/** Browsers signed in to this account; sign any of them out, or all but this one. */
export function DevicesPanel({ slug, devices }: { slug: string; devices: PortalDevice[] }) {
  const tz = useTimeZone();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const others = devices.filter((d) => !d.current).length;

  return (
    <div className="space-y-3">
      <ul className="divide-y divide-line">
        {devices.map((d) => {
          const Icon = MOBILE.test(d.device) ? Smartphone : Laptop;
          return (
            <li key={d.id} className="flex items-center gap-3 py-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-panel text-ink-2">
                <Icon size={17} />
              </span>
              <span className="min-w-0 flex-1 leading-tight">
                <span className="flex items-center gap-2 text-[13.5px] font-medium">
                  {d.device}
                  {d.current && <span className="rounded-full bg-ok-bg px-2 py-0.5 text-[11px] font-medium text-ok">This device</span>}
                </span>
                <span className="mt-0.5 block text-[12px] text-muted">
                  {d.current ? "Active now" : `Last active ${timeAgo(d.last_used_at, tz)}`}
                  {d.ip ? ` · ${d.ip}` : ""}
                </span>
              </span>
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  (!d.current || confirm("Sign this browser out?")) &&
                  start(async () => {
                    const r = await portalSignOutDeviceAction(slug, d.id, d.current);
                    if (!r.ok) setError(r.error);
                  })
                }
                className="text-[12.5px] font-medium text-muted hover:text-bad disabled:opacity-50"
              >
                Sign out
              </button>
            </li>
          );
        })}
      </ul>
      {others > 0 && (
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await portalSignOutOthersAction(slug);
              if (!r.ok) return setError(r.error);
              setNote(`Signed out of ${r.revoked} other ${r.revoked === 1 ? "browser" : "browsers"}.`);
            })
          }
          className="h-9 rounded-full border border-line-strong bg-white px-4 text-[12.5px] font-medium hover:bg-panel disabled:opacity-60"
        >
          Sign out everywhere else
        </button>
      )}
      {error && <p className="text-[12.5px] text-bad">{error}</p>}
      {note && <p className="text-[12.5px] text-ok">{note}</p>}
      <p className="text-[12px] text-muted">Don&apos;t recognise one? Sign it out, then change your password and turn on two-step verification.</p>
    </div>
  );
}
