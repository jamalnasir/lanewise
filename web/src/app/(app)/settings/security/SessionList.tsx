"use client";

import { CheckCircle2, Laptop, Smartphone, Tablet } from "lucide-react";
import { useTransition } from "react";

import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import type { SessionInfo } from "@/lib/api";
import { deviceName } from "@/lib/events";
import { timeAgo } from "@/lib/format";

import { revokeOtherSessionsAction, revokeSessionAction, revokeThisSessionAction } from "../actions";

function DeviceIcon({ ua }: { ua: string }) {
  if (/iPad|Tablet/i.test(ua)) return <Tablet size={17} />;
  if (/iPhone|Android|Mobile/i.test(ua)) return <Smartphone size={17} />;
  return <Laptop size={17} />;
}

export function SessionList({ sessions }: { sessions: SessionInfo[] }) {
  const tz = useTimeZone();
  const [pending, start] = useTransition();
  const others = sessions.filter((s) => !s.current).length;

  const revoke = (s: SessionInfo) =>
    start(async () => {
      if (s.current) return revokeThisSessionAction(s.id);
      const r = await revokeSessionAction(s.id);
      toast(r.ok ? (r.message ?? "Done") : "Couldn't sign out that device", r.ok ? undefined : r.error);
    });

  return (
    <section className="rounded-3xl bg-panel p-6">
      <div className="flex items-center justify-between">
        <p className="text-[16px] font-medium">Your devices</p>
        {others > 0 && (
          <button
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await revokeOtherSessionsAction();
                toast(r.ok ? (r.message ?? "Done") : "Couldn't sign out", r.ok ? undefined : r.error);
              })
            }
            className="text-[14px] font-medium text-brand hover:underline disabled:opacity-50"
          >
            Sign out other devices
          </button>
        )}
      </div>
      <ul className="mt-3 divide-y divide-line">
        {sessions.map((s) => (
          <li key={s.id} className="flex items-center gap-3.5 py-3.5">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white text-ink-2 shadow-card">
              <DeviceIcon ua={s.user_agent} />
            </span>
            <div className="flex-1 leading-tight">
              <p className="text-[14.5px] font-medium">{deviceName(s.user_agent)}</p>
              <p className="text-[13px] text-muted">
                {s.ip || "Unknown network"} · signed in {timeAgo(s.created_at, tz).toLowerCase()} · active{" "}
                {timeAgo(s.last_used_at, tz).toLowerCase()}
              </p>
            </div>
            {s.current ? (
              <span className="flex items-center gap-1.5 rounded-full bg-ok-bg px-3 py-1 text-[12.5px] font-medium text-ok">
                <CheckCircle2 size={14} /> This device
              </span>
            ) : (
              <button
                disabled={pending}
                onClick={() => revoke(s)}
                className="rounded-full border border-line-strong bg-white px-3.5 py-1.5 text-[13.5px] font-medium hover:bg-panel"
              >
                Sign out
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
