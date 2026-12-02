"use client";

import clsx from "clsx";
import { ArrowRight, Check, Download, KeyRound, Lock, Mail, MoreHorizontal, Plus, ShieldCheck, UserMinus, X } from "lucide-react";
import { useEffect, useState, useTransition } from "react";

import { inputClass } from "@/components/forms";
import { SettingsActions } from "@/components/settings/SettingsTopbar";
import { SettingsCard, SettingsHeader, tableFrame, TextLink, theadRow } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Avatar, Button, buttonClass, Pill } from "@/components/ui";
import type { AuthEvent, Invitation, Member, Role } from "@/lib/api";
import { fmtDateWith, timeAgo, timeUntil } from "@/lib/format";
import { describeEvent } from "@/lib/events";
import { ASSIGNABLE_ROLES, ROLES, roleLabel } from "@/lib/roles";

import { changeRoleAction, inviteAction, removeMemberAction, revokeInviteAction, type ActionResult } from "../actions";

function useAction() {
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<ActionResult>, onOk?: () => void) =>
    start(async () => {
      const r = await fn();
      if (r.ok) {
        if (r.message) toast(r.message);
        onOk?.();
      } else toast("Couldn't do that", r.error);
    });
  return { pending, run };
}

const roleColor = (role: string) => ROLES.find((x) => x.value === role)?.color ?? "#6c6c76";

function RolePill({ role }: { role: string }) {
  const r = ROLES.find((x) => x.value === role);
  const solid = role === "owner" || role === "admin";
  return (
    <span
      className={clsx("inline-flex h-6 items-center rounded-full px-3 text-[12px] font-medium whitespace-nowrap", solid && "text-white")}
      style={solid ? { background: r?.color } : { background: `${r?.color}22`, color: role === "viewer" ? "#5f5f69" : r?.color }}
    >
      {roleLabel(role)}
    </span>
  );
}

/* ---------------------------------------------------------------- invite dialog */

function InviteDialog({ onClose }: { onClose: () => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("dispatcher");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-labelledby="invite-title">
      <button className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <form
        className="relative w-full max-w-[520px] rounded-[28px] bg-white p-7 shadow-pop"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          start(async () => {
            const r = await inviteAction(email.trim(), role);
            if (r.ok) {
              toast(r.message ?? "Invitation sent", "They'll get an email with a link to join.");
              onClose();
            } else setError(r.error);
          });
        }}
      >
        <div className="flex items-start justify-between">
          <div>
            <h2 id="invite-title" className="text-[20px] font-medium tracking-[-0.02em]">
              Invite a teammate
            </h2>
            <p className="text-[13px] text-muted">They&apos;ll get an email link that expires in 7 days.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-2 hover:bg-panel" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <label className="mt-6 block">
          <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">Work email</span>
          <input
            className={inputClass}
            type="email"
            required
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@company.com"
          />
        </label>

        <fieldset className="mt-5">
          <legend className="mb-2 text-[12.5px] font-medium text-ink-2">Role</legend>
          <div className="grid grid-cols-2 gap-2">
            {ASSIGNABLE_ROLES.map((r) => (
              <label
                key={r.value}
                className={clsx(
                  "flex cursor-pointer gap-3 rounded-2xl border p-3.5 transition",
                  role === r.value ? "border-brand bg-brand-50" : "border-line hover:border-line-strong",
                )}
              >
                <input
                  type="radio"
                  name="role"
                  value={r.value}
                  checked={role === r.value}
                  onChange={() => setRole(r.value)}
                  className="sr-only"
                />
                <span className="mt-1 h-8 w-1 shrink-0 rounded-full" style={{ background: r.color }} />
                <span>
                  <span className="block text-[13px] font-medium">{r.label}</span>
                  <span className="block text-[12px] leading-snug text-muted">{r.description}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {error && <p className="mt-4 rounded-xl bg-bad-bg px-4 py-2.5 text-[13px] text-bad">{error}</p>}

        <div className="mt-6 flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={pending}>
            <Mail size={16} /> {pending ? "Sending…" : "Send invitation"}
          </Button>
        </div>
      </form>
    </div>
  );
}

/* ---------------------------------------------------------------- member row */

type Approvals = Record<string, { area: string; backup: boolean }[]>;

function MemberRow({ m, canManage, approvals }: { m: Member; canManage: boolean; approvals: { area: string; backup: boolean }[] }) {
  const tz = useTimeZone();
  const [menu, setMenu] = useState(false);
  const { pending, run } = useAction();
  const editable = canManage && !m.is_you && m.role !== "owner";

  return (
    <tr className={clsx("h-[60px] border-b border-line text-[13px] last:border-b-0 hover:bg-[#fafafb]", pending && "opacity-60")}>
      <td className="py-2.5 pr-2 pl-4">
        <div className="flex items-center gap-3">
          <Avatar name={m.name} size={32} />
          <div className="leading-tight">
            <p className="font-medium">
              {m.name} {m.is_you && <span className="ml-1 text-[12px] font-normal text-muted">(you)</span>}
            </p>
            <p className="text-[12px] text-muted">{m.email}</p>
          </div>
        </div>
      </td>
      <td className="py-2.5 pr-2">
        {editable ? (
          <select
            aria-label={`Role for ${m.name}`}
            value={m.role}
            disabled={pending}
            onChange={(e) => run(() => changeRoleAction(m.user_id, e.target.value as Role))}
            className="h-6 cursor-pointer rounded-full border border-transparent pr-1 pl-2.5 text-[12px] font-medium outline-none hover:border-line-strong focus:border-brand"
            style={{ background: `${roleColor(m.role)}22`, color: m.role === "viewer" ? "#5f5f69" : roleColor(m.role) }}
          >
            {ASSIGNABLE_ROLES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        ) : (
          <RolePill role={m.role} />
        )}
      </td>
      <td className="py-2.5 pr-2">
        {approvals.length ? (
          <span className="flex min-w-0 items-center gap-1.5 text-[12px]" title={approvals.map((a) => `${a.area}${a.backup ? " (backup)" : ""}`).join(", ")}>
            <Lock size={12} className="shrink-0 text-brand" />
            <span className="truncate">
              {approvals
                .filter((a) => !a.backup)
                .map((a) => a.area)
                .join(", ") || "Backup"}
              {approvals.some((a) => a.backup) && approvals.some((a) => !a.backup) && <span className="text-muted"> · backup</span>}
            </span>
          </span>
        ) : (
          <span className="text-[12px] text-faint">—</span>
        )}
      </td>
      <td className="py-2.5 pr-2">
        {m.two_factor_enabled ? (
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ok">
            <ShieldCheck size={14} /> On
          </span>
        ) : (
          <span className="text-[12px] text-faint">Off</span>
        )}
      </td>
      <td className="py-2.5 pr-2 text-ink-2">{timeAgo(m.last_active_at, tz)}</td>
      <td className="py-2.5 pr-2 text-ink-2">
        {fmtDateWith(m.joined_at, tz, { month: "short", day: "numeric", year: "numeric" })}
      </td>
      <td className="relative py-2.5 pr-4 text-right">
        {editable && (
          <>
            <button
              onClick={() => setMenu((x) => !x)}
              className="rounded-full p-1.5 text-faint hover:bg-panel hover:text-ink"
              aria-label={`Actions for ${m.name}`}
            >
              <MoreHorizontal size={18} />
            </button>
            {menu && (
              <div className="absolute top-12 right-4 z-10 w-56 rounded-xl bg-white p-1.5 text-left shadow-pop">
                <button
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] text-bad hover:bg-bad-bg"
                  onClick={() => {
                    setMenu(false);
                    if (confirm(`Remove ${m.name} from this workspace? They'll be signed out right away.`)) {
                      run(() => removeMemberAction(m.user_id));
                    }
                  }}
                >
                  <UserMinus size={16} /> Remove from workspace
                </button>
              </div>
            )}
          </>
        )}
      </td>
    </tr>
  );
}

function InviteRow({ inv, canManage }: { inv: Invitation; canManage: boolean }) {
  const { pending, run } = useAction();
  return (
    <tr className={clsx("border-b border-line bg-panel/60 text-[13px] last:border-b-0", pending && "opacity-60")}>
      <td className="py-2.5 pl-4" colSpan={6}>
        <div className="flex items-center gap-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-muted shadow-card">
            <Mail size={14} />
          </span>
          <div className="leading-tight">
            <p className="font-medium">{inv.email}</p>
            <p className="text-[12px] text-muted">
              Invited as {roleLabel(inv.role)} by {inv.invited_by} ·{" "}
              {inv.status === "expired" ? <span className="text-bad">expired</span> : `expires ${timeUntil(inv.expires_at)}`}
            </p>
          </div>
        </div>
      </td>
      <td className="py-2.5 pr-4 text-right whitespace-nowrap">
        {canManage && (
          <>
            <button
              disabled={pending}
              onClick={() => run(() => revokeInviteAction(inv.id))}
              className="mr-1 rounded-full px-3 py-1.5 text-[12.5px] text-muted hover:bg-panel hover:text-ink"
            >
              Revoke
            </button>
            <button
              disabled={pending}
              onClick={() => run(() => inviteAction(inv.email, inv.role))}
              className="rounded-full border border-line-strong bg-white px-3.5 py-1.5 text-[12.5px] font-medium hover:bg-panel"
            >
              Resend
            </button>
          </>
        )}
      </td>
    </tr>
  );
}

/* ---------------------------------------------------------------- page */

export function TeamManager({
  members,
  invitations,
  events,
  approvals,
  canManage,
  workspaceName,
}: {
  members: Member[];
  invitations: Invitation[];
  events: AuthEvent[];
  approvals: Approvals;
  canManage: boolean;
  workspaceName: string;
}) {
  const tz = useTimeZone();
  const [inviting, setInviting] = useState(false);
  const counts = Object.fromEntries(ROLES.map((r) => [r.value, members.filter((m) => m.role === r.value).length]));

  const enrolled = members.filter((m) => m.two_factor_enabled).length;

  return (
    <>
      {canManage && (
        <SettingsActions>
          <a href="/api/audit/export?days=30&actor=person" className={buttonClass("outline", "md", "h-10")}>
            <Download size={16} /> Export audit log
          </a>
          <Button variant="primary" className="h-10" onClick={() => setInviting(true)}>
            <Plus size={16} /> Invite member
          </Button>
        </SettingsActions>
      )}
      <SettingsHeader
        title="Team & roles"
        subtitle={
          <>
            {members.length} member{members.length === 1 ? "" : "s"}
            {invitations.length > 0 && ` and ${invitations.length} pending invite${invitations.length === 1 ? "" : "s"}`} in {workspaceName}.
            Roles decide what people can see and change.
          </>
        }
        badges={
          <>
            <Pill tone="ok" icon={<KeyRound size={13} />}>
              Password sign-in
            </Pill>
            <Pill tone={enrolled === members.length ? "ok" : "neutral"} icon={<ShieldCheck size={13} />}>
              2-step {members.length ? Math.round((enrolled / members.length) * 100) : 0}%
            </Pill>
          </>
        }
      />

      <div className={tableFrame}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[960px] text-left">
            <thead>
              <tr className={theadRow}>
                <th className="pl-4 font-medium">Member</th>
                <th className="w-[200px] font-medium">Role</th>
                <th className="w-[200px] font-medium">
                  <a href="/settings/ai" className="hover:text-ink" title="Set in Settings › AI & automation">
                    AI approvals
                  </a>
                </th>
                <th className="w-[110px] font-medium">2-step</th>
                <th className="w-[140px] font-medium">Last active</th>
                <th className="w-[140px] font-medium">Joined</th>
                <th className="w-[150px] pr-4" />
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <MemberRow key={m.user_id} m={m} canManage={canManage} approvals={approvals[m.user_id] ?? []} />
              ))}
              {invitations.map((inv) => (
                <InviteRow key={inv.id} inv={inv} canManage={canManage} />
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <SettingsCard title="Roles" subtitle="What each role can see and change">
          <div className="grid gap-2.5 sm:grid-cols-2">
            {ROLES.map((r) => (
              <div key={r.value} className="flex items-center gap-3 rounded-2xl bg-white p-3.5">
                <span className="h-8 w-1 shrink-0 rounded-full" style={{ background: r.color }} />
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="text-[13px] font-medium">{r.label}</p>
                  <p className="truncate text-[12px] text-muted">{r.description}</p>
                </div>
                <span className="num flex h-6 min-w-6 items-center justify-center rounded-full bg-panel px-1.5 text-[12px] text-muted">{counts[r.value]}</span>
              </div>
            ))}
          </div>
        </SettingsCard>
        <SettingsCard
          title="Recent team activity"
          action={
            canManage && (
              <TextLink href="/settings/audit?actor=person">
                Full audit log <ArrowRight size={13} />
              </TextLink>
            )
          }
        >
          {!canManage && <p className="text-[12.5px] text-muted">Visible to owners and admins.</p>}
          <ul>
            {events.slice(0, 6).map((e, i) => (
              <li key={i} className="flex items-center gap-3 border-t border-line py-2.5">
                <Avatar name={e.actor_name ?? e.user_name ?? "?"} size={30} />
                <div className="min-w-0 leading-tight">
                  <p className="truncate text-[13px]">
                    <span className="font-medium">{e.actor_name ?? e.user_name ?? "Someone"}</span> · {describeEvent(e)}
                  </p>
                  <p className="text-[12px] text-muted">{timeAgo(e.created_at, tz)}</p>
                </div>
              </li>
            ))}
            {canManage && events.length === 0 && <li className="border-t border-line py-3 text-[12.5px] text-muted">No activity yet.</li>}
          </ul>
        </SettingsCard>
      </div>

      {inviting && <InviteDialog onClose={() => setInviting(false)} />}
      {!canManage && (
        <p className="mt-4 flex items-center gap-2 text-[12px] text-muted">
          <Check size={14} /> Ask an owner or admin to invite people or change roles.
        </p>
      )}
    </>
  );
}
