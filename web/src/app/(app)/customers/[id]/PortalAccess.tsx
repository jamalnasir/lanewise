"use client";

import { Check, Copy, MailPlus, UserX } from "lucide-react";
import { useState, useTransition } from "react";

import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import type { PortalUserT } from "@/lib/api";
import { timeAgo } from "@/lib/format";

import { invitePortalUserAction, removePortalUserAction } from "../actions";

const field =
  "h-9 w-full rounded-lg border border-line bg-white px-2.5 text-[12.5px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100";

/**
 * Who at this customer can sign in to the read-only customer portal (their own shipments,
 * store orders and stock). Invitations are emailed; removing someone ends their access at once.
 */
export function PortalAccess({ customerId, slug, users, canEdit }: { customerId: string; slug: string; users: PortalUserT[]; canEdit: boolean }) {
  const tz = useTimeZone();
  const [pending, start] = useTransition();
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [copied, setCopied] = useState(false);
  const active = users.filter((u) => u.is_active);

  return (
    <section className="mt-5">
      <div className="flex items-center justify-between">
        <h2 className="eyebrow">Customer portal · {active.length}</h2>
        {canEdit && !adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="flex items-center gap-1 text-[12px] font-medium text-brand hover:underline"
          >
            <MailPlus size={13} /> Invite
          </button>
        )}
      </div>
      <p className="mt-1 text-[12px] text-muted">Read-only: their shipments, store orders and stock.</p>
      {adding && (
        <form
          className="mt-2 space-y-2 rounded-xl bg-white p-3"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await invitePortalUserAction(customerId, email.trim(), name.trim());
              if (!r.ok) return toast("Couldn't invite them", r.error);
              toast(`Invitation emailed to ${r.user.email}`);
              setAdding(false);
              setEmail("");
              setName("");
            });
          }}
        >
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email"
            aria-label="Email"
            className={field}
          />
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name (optional)"
            aria-label="Name"
            maxLength={160}
            className={field}
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAdding(false)} className="h-8 px-2 text-[12px] text-muted hover:text-ink">
              Cancel
            </button>
            <button
              type="submit"
              disabled={pending || !email.trim()}
              className="h-8 rounded-full bg-ink px-3 text-[12px] font-medium text-white disabled:opacity-50"
            >
              Send invitation
            </button>
          </div>
        </form>
      )}
      <ul className="mt-2 space-y-1">
        {active.map((u) => (
          <li key={u.id} className="flex items-center gap-2 py-1">
            <div className="min-w-0 flex-1 leading-tight">
              <p className="truncate text-[13px]">{u.name || u.email}</p>
              <p className="mt-0.5 truncate text-[12px] text-muted">
                {u.name ? `${u.email} · ` : ""}
                {u.has_password ? (u.last_login_at ? `signed in ${timeAgo(u.last_login_at, tz)}` : "not signed in yet") : "invited"}
                {u.two_factor_enabled ? " · two-step on" : ""}
              </p>
            </div>
            {canEdit && (
              <span className="flex shrink-0 gap-0.5">
                {!u.has_password && (
                  <button
                    type="button"
                    title="Send the invitation again"
                    aria-label={`Send ${u.email} the invitation again`}
                    disabled={pending}
                    className="rounded-full p-1.5 text-ink-2 hover:bg-white hover:text-brand"
                    onClick={() =>
                      start(async () => {
                        const r = await invitePortalUserAction(customerId, u.email, u.name);
                        if (!r.ok) return toast("Couldn't send it", r.error);
                        toast(`A new link went to ${u.email}`);
                      })
                    }
                  >
                    <MailPlus size={14} />
                  </button>
                )}
                <button
                  type="button"
                  title="Remove access"
                  aria-label={`Remove ${u.email}'s portal access`}
                  disabled={pending}
                  className="rounded-full p-1.5 text-ink-2 hover:bg-bad-bg hover:text-bad"
                  onClick={() =>
                    confirm(`Remove ${u.email}'s portal access? They're signed out at once.`) &&
                    start(async () => {
                      const r = await removePortalUserAction(customerId, u.id);
                      if (!r.ok) return toast("Couldn't remove access", r.error);
                      toast(`${u.email} no longer has portal access`);
                    })
                  }
                >
                  <UserX size={14} />
                </button>
              </span>
            )}
          </li>
        ))}
        {active.length === 0 && !adding && <li className="py-1 text-[12px] text-muted">Nobody has access yet.</li>}
      </ul>
      {slug && active.length > 0 && (
        <button
          type="button"
          onClick={async () => {
            await navigator.clipboard.writeText(`${window.location.origin}/portal/${slug}`).catch(() => undefined);
            setCopied(true);
          }}
          className="mt-1 flex items-center gap-1.5 text-[12px] font-medium text-brand hover:underline"
        >
          {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy the portal sign-in link"}
        </button>
      )}
    </section>
  );
}
