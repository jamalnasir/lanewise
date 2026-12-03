"use client";

import { ArrowLeft, Zap } from "lucide-react";
import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";

import { Field, Notice, PasswordInput, SubmitButton, TextInput, type FormState } from "@/components/forms";
import { Avatar } from "@/components/ui";
import type { PortalDemoAccount } from "@/lib/portal";

import { portalDemoLoginAction, portalForgotAction, portalLoginAction } from "../../actions";

function Forgot({ slug, onBack }: { slug: string; onBack: () => void }) {
  const [state, action] = useActionState<FormState, FormData>(portalForgotAction, {});
  return (
    <>
      <h1 className="text-[28px] leading-tight font-normal tracking-[-0.03em]">Reset your password</h1>
      {state.ok ? (
        <div className="mt-6">
          <Notice tone="ok">
            If {state.values?.email} has access to this portal, a link to set a new password is on its way. It works for 2 hours.
          </Notice>
        </div>
      ) : (
        <form action={action} className="mt-6 space-y-5">
          {state.error && <Notice tone="bad">{state.error}</Notice>}
          <input type="hidden" name="slug" value={slug} />
          <Field label="Email">
            <TextInput name="email" type="email" autoComplete="email" required autoFocus defaultValue={state.values?.email} />
          </Field>
          <SubmitButton pendingText="Sending…">Email me a link</SubmitButton>
        </form>
      )}
      <button type="button" onClick={onBack} className="mt-6 inline-flex items-center gap-2 text-[13px] font-medium hover:underline">
        <ArrowLeft size={16} /> Back to sign in
      </button>
    </>
  );
}

function DemoButton({ account }: { account: PortalDemoAccount }) {
  const { pending, data } = useFormStatus();
  const mine = pending && data?.get("email") === account.email;
  return (
    <button
      type="submit"
      name="email"
      value={account.email}
      disabled={pending}
      title={`Sign in as ${account.name} (${account.email})`}
      className="flex min-w-0 items-center gap-2.5 rounded-xl bg-white px-3 py-2.5 text-left shadow-card transition hover:-translate-y-px hover:shadow-pop disabled:opacity-60"
    >
      <Avatar name={account.name} size={30} />
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-[12.5px] font-medium">{mine ? "Signing in…" : account.customer_name}</span>
        <span className="block truncate text-[11.5px] text-muted">{account.name}</span>
      </span>
    </button>
  );
}

/** Local development only: one button per seeded portal account, no password needed. */
function DemoSignIn({ slug, accounts }: { slug: string; accounts: PortalDemoAccount[] }) {
  const [state, action] = useActionState<FormState, FormData>(portalDemoLoginAction, {});
  return (
    <section className="mt-8 rounded-2xl bg-panel p-4" aria-labelledby="portal-demo-title">
      <p id="portal-demo-title" className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2">
        <Zap size={14} className="text-brand" /> Demo: sign in as a customer
      </p>
      {state.error && (
        <div className="mt-3">
          <Notice tone="bad">{state.error}</Notice>
        </div>
      )}
      <form action={action} className="mt-3 grid grid-cols-1 gap-2">
        <input type="hidden" name="slug" value={slug} />
        {accounts.map((a) => (
          <DemoButton key={a.email} account={a} />
        ))}
      </form>
      <p className="mt-3 text-[11.5px] text-faint">Local development only. Each button is one customer, no password needed.</p>
    </section>
  );
}

export function PortalLoginForm({
  slug,
  company,
  notice,
  demo = [],
}: {
  slug: string;
  company: string;
  notice?: string;
  demo?: PortalDemoAccount[];
}) {
  const [state, action] = useActionState<FormState, FormData>(portalLoginAction, {});
  const [forgot, setForgot] = useState(false);
  if (forgot) return <Forgot slug={slug} onBack={() => setForgot(false)} />;
  return (
    <>
      <p className="eyebrow">{company}</p>
      <h1 className="mt-2 text-[30px] leading-tight font-normal tracking-[-0.03em]">Customer portal</h1>
      <p className="mt-2 text-[14px] text-muted">
        Your shipments, orders and stock with {company}
        {company.endsWith(".") ? "" : "."}
      </p>
      <form action={action} className="mt-8 space-y-5">
        {state.error ? <Notice tone="bad">{state.error}</Notice> : notice ? <Notice tone="ok">{notice}</Notice> : null}
        <input type="hidden" name="slug" value={slug} />
        <Field label="Email">
          <TextInput name="email" type="email" autoComplete="email" required autoFocus defaultValue={state.values?.email} />
        </Field>
        <Field
          label="Password"
          aside={
            <button type="button" onClick={() => setForgot(true)} className="text-[12px] font-medium text-brand hover:underline">
              Forgot password?
            </button>
          }
        >
          <PasswordInput name="password" autoComplete="current-password" required />
        </Field>
        <SubmitButton pendingText="Signing in…">Sign in</SubmitButton>
      </form>
      <p className="mt-6 text-[12.5px] text-muted">No account yet? Ask your contact at {company} to invite you.</p>
      {demo.length > 0 && <DemoSignIn slug={slug} accounts={demo} />}
    </>
  );
}
