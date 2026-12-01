"use client";

import clsx from "clsx";
import { Check, Mail, MoreHorizontal, Plus, ShieldCheck, UserMinus, X } from "lucide-react";
import { useEffect, useState, useTransition } from "react";

import { inputClass } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Avatar, Button, Pill } from "@/components/ui";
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

function RolePill({ role }: { role: string }) {
  const r = ROLES.find((x) => x.value === role);
  const solid = role === "owner" || role === "admin";
  return (
    <span
      className={clsx("inline-flex rounded-full px-2.5 py-1 text-[12.5px] font-medium whitespace-nowrap", solid && "text-white")}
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
            <h2 id="invite-title" className="text-[22px] font-medium tracking-[-0.02em]">
              Invite a teammate
            </h2>
            <p className="text-[14px] text-muted">They&apos;ll get an email link that expires in 7 days.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-2 hover:bg-panel" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <label className="mt-6 block">
          <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Work email</span>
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
          <legend className="mb-2 text-[13.5px] font-medium text-ink-2">Role</legend>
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
                  <span className="block text-[14px] font-medium">{r.label}</span>
                  <span className="block text-[12.5px] leading-snug text-muted">{r.description}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {error && <p className="mt-4 rounded-xl bg-bad-bg px-4 py-2.5 text-[14px] text-bad">{error}</p>}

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

function MemberRow({ m, canManage }: { m: Member; canManage: boolean }) {
  const tz = useTimeZone();
  const [menu, setMenu] = useState(false);
  const { pending, run } = useAction();
  const editable = canManage && !m.is_you && m.role !== "owner";

  return (
    <tr className={clsx("text-[14.5px]", pending && "opacity-60")}>
      <td className="border-b border-line py-3.5 pl-5">
        <div className="flex items-center gap-3">
          <Avatar name={m.name} size={38} />
          <div className="leading-tight">
            <p className="font-medium">
              {m.name} {m.is_you && <span className="ml-1 text-[12.5px] font-normal text-muted">(you)</span>}
            </p>
            <p className="text-[13px] text-muted">{m.email}</p>
          </div>
        </div>
      </td>
      <td className="border-b border-line py-3.5">
        {editable ? (
          <select
            aria-label={`Role for ${m.name}`}
            value={m.role}
            disabled={pending}
            onChange={(e) => run(() => changeRoleAction(m.user_id, e.target.value as Role))}
            className="h-9 rounded-full border border-line bg-white px-3 text-[13.5px] font-medium outline-none hover:border-line-strong focus:border-brand"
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
      <td className="border-b border-line py-3.5">
        {m.two_factor_enabled ? (
          <span className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-ok">
            <ShieldCheck size={15} /> On
          </span>
        ) : (
          <span className="text-[13.5px] text-faint">Off</span>
        )}
      </td>
      <td className="border-b border-line py-3.5 text-muted">{timeAgo(m.last_active_at, tz)}</td>
      <td className="border-b border-line py-3.5 text-muted">
        {fmtDateWith(m.joined_at, tz, { month: "short", day: "numeric", year: "numeric" })}
      </td>
      <td className="relative border-b border-line py-3.5 pr-4 text-right">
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
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[14px] text-bad hover:bg-bad-bg"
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
    <tr className={clsx("bg-[#fafafb] text-[14px]", pending && "opacity-60")}>
      <td className="border-b border-line py-3 pl-5" colSpan={5}>
        <div className="flex items-center gap-3">
          <span className="flex h-[38px] w-[38px] items-center justify-center rounded-full border border-dashed border-line-strong text-muted">
            <Mail size={16} />
          </span>
          <div className="leading-tight">
            <p className="font-medium">{inv.email}</p>
            <p className="text-[13px] text-muted">
              Invited as {roleLabel(inv.role)} by {inv.invited_by} ·{" "}
              {inv.status === "expired" ? <span className="text-bad">expired</span> : `expires ${timeUntil(inv.expires_at)}`}
            </p>
          </div>
        </div>
      </td>
      <td className="border-b border-line py-3 pr-4 text-right whitespace-nowrap">
        {canManage && (
          <>
            <button
              disabled={pending}
              onClick={() => run(() => revokeInviteAction(inv.id))}
              className="mr-1 rounded-full px-3 py-1.5 text-[13.5px] text-muted hover:bg-panel hover:text-ink"
            >
              Revoke
            </button>
            <button
              disabled={pending}
              onClick={() => run(() => inviteAction(inv.email, inv.role))}
              className="rounded-full border border-line-strong bg-white px-3.5 py-1.5 text-[13.5px] font-medium hover:bg-panel"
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
  canManage,
  workspaceName,
}: {
  members: Member[];
  invitations: Invitation[];
  events: AuthEvent[];
  canManage: boolean;
  workspaceName: string;
}) {
  const tz = useTimeZone();
  const [inviting, setInviting] = useState(false);
  const counts = Object.fromEntries(ROLES.map((r) => [r.value, members.filter((m) => m.role === r.value).length]));

  return (
    <>
      <div className="mb-5 flex items-start justify-between gap-6">
        <div>
          <h2 className="text-[20px] font-medium tracking-[-0.01em]">Team & roles</h2>
          <p className="text-[14px] text-muted">
            {members.length} member{members.length === 1 ? "" : "s"}
            {invitations.length > 0 && ` and ${invitations.length} pending invite${invitations.length === 1 ? "" : "s"}`}{" "}
            in {workspaceName}. Roles decide what people can see and change.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Pill tone="ok" icon={<ShieldCheck size={14} />}>
            Password sign-in
          </Pill>
          {canManage && (
            <Button variant="primary" onClick={() => setInviting(true)}>
              <Plus size={17} /> Invite member
            </Button>
          )}
        </div>
      </div>

      <div className="overflow-hidden rounded-3xl bg-panel p-1.5">
        <table className="w-full border-separate border-spacing-0 text-left">
          <thead>
            <tr className="eyebrow">
              <th className="py-3.5 pl-5 font-medium">Member</th>
              <th className="py-3.5 font-medium">Role</th>
              <th className="py-3.5 font-medium">2-step</th>
              <th className="py-3.5 font-medium">Last active</th>
              <th className="py-3.5 font-medium">Joined</th>
              <th className="w-40 py-3.5 pr-4" />
            </tr>
          </thead>
          <tbody className="bg-white [&>tr:first-child>td:first-child]:rounded-tl-2xl [&>tr:first-child>td:last-child]:rounded-tr-2xl [&>tr:last-child>td]:border-b-0 [&>tr:last-child>td:first-child]:rounded-bl-2xl [&>tr:last-child>td:last-child]:rounded-br-2xl">
            {members.map((m) => (
              <MemberRow key={m.user_id} m={m} canManage={canManage} />
            ))}
            {invitations.map((inv) => (
              <InviteRow key={inv.id} inv={inv} canManage={canManage} />
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-5 grid grid-cols-[1fr_380px] gap-5">
        <section className="rounded-3xl bg-panel p-5">
          <p className="text-[16px] font-medium">Roles</p>
          <div className="mt-3 grid grid-cols-2 gap-2.5">
            {ROLES.map((r) => (
              <div key={r.value} className="flex items-center gap-3 rounded-2xl bg-white p-3.5">
                <span className="h-9 w-1 shrink-0 rounded-full" style={{ background: r.color }} />
                <div className="flex-1 leading-tight">
                  <p className="text-[14.5px] font-medium">{r.label}</p>
                  <p className="text-[12.5px] text-muted">{r.description}</p>
                </div>
                <span className="num rounded-full bg-panel px-2 py-0.5 text-[12.5px] text-muted">{counts[r.value]}</span>
              </div>
            ))}
          </div>
        </section>
        <section className="rounded-3xl bg-panel p-5">
          <p className="text-[16px] font-medium">Recent team activity</p>
          {!canManage && <p className="mt-2 text-[13.5px] text-muted">Visible to owners and admins.</p>}
          <ul className="mt-3 space-y-3">
            {events.slice(0, 6).map((e, i) => (
              <li key={i} className="flex gap-3">
                <Avatar name={e.actor_name ?? e.user_name ?? "?"} size={30} />
                <div className="min-w-0 leading-tight">
                  <p className="text-[13.5px]">
                    <span className="font-medium">{e.actor_name ?? e.user_name ?? "Someone"}</span> · {describeEvent(e)}
                  </p>
                  <p className="text-[12.5px] text-muted">{timeAgo(e.created_at, tz)}</p>
                </div>
              </li>
            ))}
            {canManage && events.length === 0 && <li className="text-[13.5px] text-muted">No activity yet.</li>}
          </ul>
        </section>
      </div>

      {inviting && <InviteDialog onClose={() => setInviting(false)} />}
      {!canManage && (
        <p className="mt-4 flex items-center gap-2 text-[13px] text-muted">
          <Check size={14} /> Ask an owner or admin to invite people or change roles.
        </p>
      )}
    </>
  );
}
