import { AlertTriangle, ArrowRight, Check, Database, KeyRound, LogIn, ShieldCheck } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { SettingsActions } from "@/components/settings/SettingsTopbar";
import { DefRow, SettingsCard, SettingsHeader, TextLink } from "@/components/settings/ui";
import { buttonClass, Pill } from "@/components/ui";
import { api, getMe, type AuthEvent, type Me, type Member, type SessionInfo } from "@/lib/api";
import { describeEvent, WARNING_EVENTS } from "@/lib/events";
import { timeAgo } from "@/lib/format";
import { isAdmin } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { RequirePortalTwoFactor } from "./RequirePortalTwoFactor";
import { RequireTwoFactor } from "./RequireTwoFactor";
import { SessionList } from "./SessionList";


export const metadata = { title: "Security" };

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
  const admin = isAdmin(me.role);
  const enrolled = members.filter((m) => m.two_factor_enabled).length;

  return (
    <>
      <SettingsActions>
        <Link href="/settings/security/two-factor" className={buttonClass(me.two_factor_enabled ? "outline" : "primary", "md", "h-10")}>
          <KeyRound size={16} /> {me.two_factor_enabled ? "Manage two-step" : "Set up two-step"}
        </Link>
      </SettingsActions>
      <SettingsHeader
        title="Security"
        subtitle={`Sign in, devices and data protection for the ${me.organization.name} workspace.`}
        badges={
          <>
            <Pill tone="ok" icon={<Database size={13} />}>
              Dedicated database
            </Pill>
            <Pill tone={enrolled === members.length ? "ok" : "neutral"} icon={<ShieldCheck size={13} />}>
              2-step {enrolled} of {members.length}
            </Pill>
          </>
        }
      />

      <div className="grid items-start gap-5 xl:grid-cols-2">
        <SettingsCard title="Sign in" subtitle="Applies to every member of this workspace">
          <div>
            <DefRow label="Email and password" hint="At least 10 characters, stored with Argon2id hashing">
              <Pill tone="ok" icon={<Check size={13} />}>
                On
              </Pill>
            </DefRow>
            <DefRow label="Two-step verification (you)" hint={me.two_factor_enabled ? "Authenticator app codes after your password" : "Add a code from your phone after your password"}>
              <Link
                href="/settings/security/two-factor"
                className={
                  me.two_factor_enabled
                    ? "inline-flex items-center gap-1.5 rounded-full bg-ok-bg px-3 py-1 text-[12px] font-medium text-ok"
                    : "inline-flex rounded-full bg-brand px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-brand-600"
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
            </DefRow>
            <RequireTwoFactor
              required={me.organization.require_two_factor ?? false}
              enrolled={enrolled}
              total={members.length}
              canEdit={admin}
              selfEnrolled={me.two_factor_enabled}
            />
            <RequirePortalTwoFactor required={me.organization.require_portal_two_factor ?? false} canEdit={admin} />
            <DefRow label="Single sign-on" hint="Okta, Microsoft Entra ID, Google Workspace">
              <Pill tone="neutral">Planned</Pill>
            </DefRow>
            <DefRow label="Session length">30 days</DefRow>
          </div>
        </SettingsCard>

        <SettingsCard title="Data protection" subtitle="How this workspace's data is kept apart">
          <div>
            <DefRow label="Shipments, customers and messages">Dedicated database</DefRow>
            <DefRow label="Sign-in accounts and membership">Shared control database</DefRow>
            <DefRow label="Access tokens">Short-lived · 15 minutes</DefRow>
            <DefRow label="Token checks">Against your live session, every request</DefRow>
            <DefRow label="Stolen-token protection" hint="Copied sign-in tokens end the session">
              <Pill tone="ok" icon={<ShieldCheck size={13} />}>
                On
              </Pill>
            </DefRow>
          </div>
        </SettingsCard>
      </div>

      <div className="mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <SessionList sessions={sessions} />

        <SettingsCard
          title="Security events"
          action={
            admin && (
              <TextLink href="/settings/audit?category=security">
                Audit logs <ArrowRight size={13} />
              </TextLink>
            )
          }
        >
          {!admin && <p className="text-[12.5px] text-muted">Visible to owners and admins.</p>}
          <ul>
            {events.slice(0, 8).map((e, i) => {
              const warn = WARNING_EVENTS.has(e.kind);
              const Icon = warn ? AlertTriangle : e.kind === "login" ? LogIn : KeyRound;
              return (
                <li key={i} className="flex items-center gap-3 border-t border-line py-2.5">
                  <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${warn ? "bg-warn-bg text-warn" : "bg-white text-ink-2 shadow-card"}`}>
                    <Icon size={14} />
                  </span>
                  <div className="min-w-0 leading-tight">
                    <p className="truncate text-[13px] font-medium">{describeEvent(e)}</p>
                    <p className="truncate text-[12px] text-muted">
                      {e.actor_name ?? e.user_name ?? (typeof e.detail.email === "string" ? e.detail.email : "Unknown")} · {timeAgo(e.created_at, tz)}
                      {e.ip ? ` · ${e.ip}` : ""}
                    </p>
                  </div>
                </li>
              );
            })}
            {admin && events.length === 0 && <li className="border-t border-line py-3 text-[12.5px] text-muted">No events yet.</li>}
          </ul>
        </SettingsCard>
      </div>
    </>
  );
}
