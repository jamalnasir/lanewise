"use client";

import { CheckCircle2, Laptop, Smartphone, Tablet } from "lucide-react";
import { useTransition } from "react";

import { IconTile, SettingsCard, TextButton } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import type { SessionInfo } from "@/lib/api";
import { deviceName } from "@/lib/events";
import { timeAgo } from "@/lib/format";

import { revokeOtherSessionsAction, revokeSessionAction, revokeThisSessionAction } from "../actions";

function DeviceIcon({ ua }: { ua: string }) {
  if (/iPad|Tablet/i.test(ua)) return <Tablet size={15} />;
  if (/iPhone|Android|Mobile/i.test(ua)) return <Smartphone size={15} />;
  return <Laptop size={15} />;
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
    <SettingsCard
      title="Your active sessions"
      subtitle="Devices signed in to your account"
      action={
        others > 0 && (
          <TextButton
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await revokeOtherSessionsAction();
                toast(r.ok ? (r.message ?? "Done") : "Couldn't sign out", r.ok ? undefined : r.error);
              })
            }
          >
            Sign out other sessions
          </TextButton>
        )
      }
    >
      <ul>
        {sessions.map((s) => (
          <li key={s.id} className="flex items-center gap-3 border-t border-line py-2.5">
            <IconTile>
              <DeviceIcon ua={s.user_agent} />
            </IconTile>
            <div className="min-w-0 flex-1 leading-tight">
              <p className="truncate text-[13px] font-medium">{deviceName(s.user_agent)}</p>
              <p className="truncate text-[12px] text-muted">
                {s.ip || "Unknown network"} · signed in {timeAgo(s.created_at, tz).toLowerCase()} · active {timeAgo(s.last_used_at, tz).toLowerCase()}
              </p>
            </div>
            {s.current ? (
              <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-ok-bg px-3 py-1 text-[12px] font-medium text-ok">
                <CheckCircle2 size={13} /> This device
              </span>
            ) : (
              <button disabled={pending} onClick={() => revoke(s)} className="h-8 shrink-0 rounded-full px-3 text-[12px] font-medium hover:bg-white disabled:opacity-50">
                Sign out
              </button>
            )}
          </li>
        ))}
      </ul>
    </SettingsCard>
  );
}
