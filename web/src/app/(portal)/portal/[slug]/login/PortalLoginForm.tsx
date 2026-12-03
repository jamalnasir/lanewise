"use client";

import { ArrowLeft, ShieldCheck, Zap } from "lucide-react";
import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";

import { CodeInput } from "@/components/CodeInput";
import { Field, Notice, PasswordInput, SubmitButton, TextInput, type FormState } from "@/components/forms";
import { Avatar } from "@/components/ui";
import type { PortalDemoAccount } from "@/lib/portal";

import { portalDemoLoginAction, portalForgotAction, portalLoginAction, portalVerifyAction } from "../../actions";

/** Two-step verification is on: a code from the authenticator app, or a recovery code. */
function CodeStep({ slug, email, mfaToken }: { slug: string; email: string; mfaToken: string }) {
  const [state, action] = useActionState<FormState, FormData>(portalVerifyAction, { values: { email, mfa_token: mfaToken } });
  // The challenge expired: back to the password.
  if (!state.values?.mfa_token) return <PortalExpired email={email} error={state.error} slug={slug} />;
  return (
    <>
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand">
        <ShieldCheck size={22} />
      </span>
      <h1 className="mt-5 text-[26px] leading-tight font-normal tracking-[-0.03em]">Two-step verification</h1>
      <p className="mt-2 text-[14px] text-muted">
        Enter the code from your authenticator app for <span className="font-medium text-ink">{email}</span>.
      </p>
      <form action={action} className="mt-8 space-y-5">
        {state.error && <Notice tone="bad">{state.error}</Notice>}
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="email" value={email} />
        <input type="hidden" name="mfa_token" value={state.values.mfa_token} />
        <CodeInput />
        <SubmitButton pendingText="Verifying…">Verify and sign in</SubmitButton>
      </form>
      <p className="mt-6 text-[12.5px] text-muted">
        Lost your phone? Use one of the recovery codes you saved, or ask your contact to reset your access.
      </p>
      <a href={`/portal/${slug}/login`} className="mt-4 inline-flex items-center gap-2 text-[13px] font-medium hover:underline">
        <ArrowLeft size={16} /> Use a different account
      </a>
    </>
  );
}

function PortalExpired({ email, error, slug }: { email: string; error?: string; slug: string }) {
  return (
    <>
      <h1 className="text-[26px] leading-tight font-normal tracking-[-0.03em]">Sign in again</h1>
      <div className="mt-6">
        <Notice tone="bad">{error ?? "That took too long."}</Notice>
      </div>
      <a href={`/portal/${slug}/login`} className="mt-6 inline-flex items-center gap-2 text-[13px] font-medium hover:underline">
        <ArrowLeft size={16} /> Back to sign in{email ? ` as ${email}` : ""}
      </a>
    </>
  );
}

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
function DemoSignIn({
  slug,
  accounts,
  action,
  state,
}: {
  slug: string;
  accounts: PortalDemoAccount[];
  action: (f: FormData) => void;
  state: FormState;
}) {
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
  const [demoState, demoAction] = useActionState<FormState, FormData>(portalDemoLoginAction, {});
  const [forgot, setForgot] = useState(false);
  if (forgot) return <Forgot slug={slug} onBack={() => setForgot(false)} />;
  const challenge = state.values?.mfa_token ? state.values : demoState.values?.mfa_token ? demoState.values : null;
  if (challenge?.mfa_token) return <CodeStep slug={slug} email={challenge.email ?? ""} mfaToken={challenge.mfa_token} />;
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
      {demo.length > 0 && <DemoSignIn slug={slug} accounts={demo} action={demoAction} state={demoState} />}
    </>
  );
}
