"use client";

import { ArrowLeft, ShieldCheck, Zap } from "lucide-react";
import Link from "next/link";
import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import { CodeInput } from "@/components/CodeInput";
import { Field, Notice, PasswordInput, SubmitButton, TextInput, type FormState } from "@/components/forms";
import { Avatar } from "@/components/ui";
import { roleLabel } from "@/lib/roles";

import { demoLoginAction, loginAction, verifyCodeAction } from "../actions";

export type DemoAccounts = { company: string; accounts: { email: string; name: string; role: string }[] };

function DemoButton({ account }: { account: DemoAccounts["accounts"][number] }) {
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
        <span className="block text-[12.5px] font-medium">{mine ? "Signing in…" : roleLabel(account.role)}</span>
        <span className="block truncate text-[11.5px] text-muted">{account.name}</span>
      </span>
    </button>
  );
}

function DemoSignIn({ demo, next, action, error }: { demo: DemoAccounts; next: string; action: (f: FormData) => void; error?: string }) {
  return (
    <section className="mt-8 rounded-2xl bg-panel p-4" aria-labelledby="demo-title">
      <p id="demo-title" className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2">
        <Zap size={14} className="text-brand" /> Demo: sign in to {demo.company} as
      </p>
      {error && (
        <div className="mt-3">
          <Notice tone="bad">{error}</Notice>
        </div>
      )}
      <form action={action} className="mt-3 grid grid-cols-2 gap-2">
        <input type="hidden" name="next" value={next} />
        {demo.accounts.map((a) => (
          <DemoButton key={a.email} account={a} />
        ))}
      </form>
      <p className="mt-3 text-[11.5px] text-faint">Local development only. Each button is one role, no password needed.</p>
    </section>
  );
}

function CodeStep({ next, email, mfaToken, initialError }: { next: string; email: string; mfaToken: string; initialError?: string }) {
  const [state, action] = useActionState<FormState, FormData>(verifyCodeAction, {
    error: initialError,
    values: { email, mfa_token: mfaToken },
  });
  // Challenge expired: the action drops the token and we go back to the password step.
  if (!state.values?.mfa_token) return <PasswordStep next={next} initial={state} />;
  return (
    <>
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand">
        <ShieldCheck size={22} />
      </span>
      <h1 className="mt-5 text-[30px] leading-tight font-normal tracking-[-0.03em]">Two-step verification</h1>
      <p className="mt-2 text-[14px] text-muted">
        Enter the code from your authenticator app for <span className="font-medium text-ink">{email}</span>.
      </p>
      <form action={action} className="mt-8 space-y-5">
        {state.error && <Notice tone="bad">{state.error}</Notice>}
        <input type="hidden" name="next" value={next} />
        <input type="hidden" name="email" value={email} />
        <input type="hidden" name="mfa_token" value={state.values.mfa_token} />
        <CodeInput />
        <SubmitButton pendingText="Verifying…">Verify and sign in</SubmitButton>
      </form>
      <p className="mt-6 text-[12.5px] text-muted">
        Lost your phone? Use one of the recovery codes you saved when you turned on two-step verification.
      </p>
      <Link href="/login" className="mt-6 inline-flex items-center gap-2 text-[13px] font-medium hover:underline">
        <ArrowLeft size={16} /> Use a different account
      </Link>
    </>
  );
}

function PasswordStep({
  next,
  notice,
  showDemoHint,
  demo,
  initial,
}: {
  next: string;
  notice?: string;
  showDemoHint?: boolean;
  demo?: DemoAccounts | null;
  initial?: FormState;
}) {
  const [state, action] = useActionState<FormState, FormData>(loginAction, initial ?? {});
  const [demoState, demoAction] = useActionState<FormState, FormData>(demoLoginAction, {});
  const challenge = state.values?.mfa_token ? state.values : demoState.values?.mfa_token ? demoState.values : null;
  if (challenge?.mfa_token) {
    return <CodeStep next={next} email={challenge.email ?? ""} mfaToken={challenge.mfa_token} />;
  }
  return (
    <>
      <h1 className="text-[32px] leading-tight font-normal tracking-[-0.03em]">Welcome back</h1>
      <p className="mt-2 text-[14px] text-muted">Sign in to your Lanewise workspace.</p>

      <form action={action} className="mt-8 space-y-5">
        {state.error ? <Notice tone="bad">{state.error}</Notice> : notice ? <Notice tone="ok">{notice}</Notice> : null}
        <input type="hidden" name="next" value={next} />
        <Field label="Work email">
          <TextInput
            name="email"
            type="email"
            autoComplete="email"
            required
            autoFocus
            defaultValue={state.values?.email}
            placeholder="you@company.com"
          />
        </Field>
        <Field
          label="Password"
          aside={
            <Link href="/forgot-password" className="text-[12px] font-medium text-brand hover:underline">
              Forgot password?
            </Link>
          }
        >
          <PasswordInput name="password" autoComplete="current-password" required />
        </Field>
        <SubmitButton pendingText="Signing in…">Sign in</SubmitButton>
      </form>

      <p className="mt-6 text-center text-[13px] text-muted">
        New to Lanewise?{" "}
        <Link href="/signup" className="font-medium text-ink hover:underline">
          Create a workspace
        </Link>
      </p>

      {demo && <DemoSignIn demo={demo} next={next} action={demoAction} error={demoState.error} />}

      {showDemoHint && !demo && (
        <p className="mt-8 rounded-xl bg-panel px-4 py-3 text-[12px] leading-relaxed text-muted">
          <span className="font-medium text-ink-2">Local demo.</span> Run the seed script, then sign in as{" "}
          <span className="font-mono">demo@bayline.example.com</span>. The password is in{" "}
          <span className="font-mono">backend/app/scripts/seed.py</span>.
        </p>
      )}
    </>
  );
}

export function LoginForm({
  next,
  notice,
  showDemoHint,
  demo,
}: {
  next: string;
  notice?: string;
  showDemoHint: boolean;
  demo: DemoAccounts | null;
}) {
  return <PasswordStep next={next} notice={notice} showDemoHint={showDemoHint} demo={demo} />;
}
