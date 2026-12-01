import { AlertTriangle, Check, KeyRound, LogIn, ShieldCheck } from "lucide-react";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Pill } from "@/components/ui";
import Link from "next/link";

import { api, getMe, type AuthEvent, type Me, type Member, type SessionInfo } from "@/lib/api";
import { describeEvent, WARNING_EVENTS } from "@/lib/events";
import { timeAgo } from "@/lib/format";
import { isAdmin } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { RequireTwoFactor } from "./RequireTwoFactor";
import { SessionList } from "./SessionList";

export const metadata = { title: "Security" };

function Setting({ title, hint, value }: { title: string; hint: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center gap-4 border-b border-line py-3.5 last:border-b-0">
      <div className="flex-1">
        <p className="text-[14.5px] font-medium">{title}</p>
        <p className="text-[13px] text-muted">{hint}</p>
      </div>
      <div className="text-[14px]">{value}</div>
    </div>
  );
}

export default async function SecurityPage() {
  const tz = await getTimeZone();
  let me: Me;
  let sessions: SessionInfo[];
  let members: Member[];
  let events: AuthEvent[] = [];
  try {
    [me, sessions, members] = await Promise.all([getMe(), api.sessions(), api.members()]);
    if (isAdmin(me.role)) events = await api.events();
  } catch (e) {
    return <ApiErrorState error={e} />;
  }

  return (
    <>
      <div className="mb-5">
        <h2 className="text-[20px] font-medium tracking-[-0.01em]">Security</h2>
        <p className="text-[14px] text-muted">Sign-in, devices and account activity for {me.organization.name}.</p>
      </div>

      <div className="grid grid-cols-2 gap-5">
        <section className="rounded-3xl bg-panel p-6">
          <p className="text-[16px] font-medium">Sign in</p>
          <p className="text-[13px] text-muted">Applies to every member of this workspace</p>
          <div className="mt-3">
            <Setting
              title="Email and password"
              hint="At least 10 characters, stored with Argon2id hashing"
              value={<Pill tone="ok" icon={<Check size={13} />}>On</Pill>}
            />
            <Setting
              title="Two-step verification (you)"
              hint={me.two_factor_enabled ? "Authenticator app codes after your password" : "Add a code from your phone after your password"}
              value={
                <Link
                  href="/settings/security/two-factor"
                  className={
                    me.two_factor_enabled
                      ? "inline-flex items-center gap-1.5 rounded-full bg-ok-bg px-3 py-1 text-[13px] font-medium text-ok"
                      : "inline-flex rounded-full bg-brand px-3.5 py-1.5 text-[13px] font-medium text-white hover:bg-brand-600"
                  }
                >
                  {me.two_factor_enabled ? (
                    <>
                      <Check size={13} /> On · Manage
                    </>
                  ) : (
                    "Set up"
                  )}
                </Link>
              }
            />
            <RequireTwoFactor
              required={me.organization.require_two_factor ?? false}
              enrolled={members.filter((m) => m.two_factor_enabled).length}
              total={members.length}
              canEdit={isAdmin(me.role)}
              selfEnrolled={me.two_factor_enabled}
            />
            <Setting title="Single sign-on" hint="Okta, Microsoft Entra ID, Google Workspace" value={<Pill tone="neutral">Planned</Pill>} />
            <Setting title="Session length" hint="Each device stays signed in for up to 30 days" value="30 days" />
          </div>
        </section>

        <section className="rounded-3xl bg-panel p-6">
          <p className="text-[16px] font-medium">Data protection</p>
          <p className="text-[13px] text-muted">How this workspace&apos;s data is kept apart</p>
          <div className="mt-3">
            <Setting title="Storage" hint="Shipments, customers and messages" value="Dedicated database" />
            <Setting title="Shared directory" hint="Only sign-in accounts and workspace membership" value="Control database" />
            <Setting title="Access tokens" hint="Short-lived, checked against your live session on every request" value="15 minutes" />
            <Setting title="Stolen-token protection" hint="Copied sign-in tokens end the session" value={<Pill tone="ok" icon={<ShieldCheck size={13} />}>On</Pill>} />
          </div>
        </section>
      </div>

      <div className="mt-5 grid grid-cols-[1fr_400px] gap-5">
        <SessionList sessions={sessions} />

        <section className="rounded-3xl bg-panel p-6">
          <p className="text-[16px] font-medium">Security events</p>
          {!isAdmin(me.role) && <p className="mt-2 text-[13.5px] text-muted">Visible to owners and admins.</p>}
          <ul className="mt-3 space-y-3.5">
            {events.slice(0, 8).map((e, i) => {
              const warn = WARNING_EVENTS.has(e.kind);
              const Icon = warn ? AlertTriangle : e.kind === "login" ? LogIn : KeyRound;
              return (
                <li key={i} className="flex gap-3">
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${warn ? "bg-warn-bg text-warn" : "bg-white text-ink-2"}`}
                  >
                    <Icon size={15} />
                  </span>
                  <div className="leading-tight">
                    <p className="text-[14px] font-medium">{describeEvent(e)}</p>
                    <p className="text-[12.5px] text-muted">
                      {e.actor_name ?? e.user_name ?? (typeof e.detail.email === "string" ? e.detail.email : "Unknown")} ·{" "}
                      {timeAgo(e.created_at, tz)}
                      {e.ip ? ` · ${e.ip}` : ""}
                    </p>
                  </div>
                </li>
              );
            })}
            {isAdmin(me.role) && events.length === 0 && <li className="text-[13.5px] text-muted">No events yet.</li>}
          </ul>
        </section>
      </div>
    </>
  );
}
