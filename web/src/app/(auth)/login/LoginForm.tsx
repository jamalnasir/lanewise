"use client";

import { ArrowLeft, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useActionState } from "react";

import { CodeInput } from "@/components/CodeInput";
import { Field, Notice, PasswordInput, SubmitButton, TextInput, type FormState } from "@/components/forms";

import { loginAction, verifyCodeAction } from "../actions";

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
      <h1 className="mt-5 text-[34px] leading-tight font-normal tracking-[-0.03em]">Two-step verification</h1>
      <p className="mt-2 text-[15px] text-muted">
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
      <p className="mt-6 text-[13.5px] text-muted">
        Lost your phone? Use one of the recovery codes you saved when you turned on two-step verification.
      </p>
      <Link href="/login" className="mt-6 inline-flex items-center gap-2 text-[14px] font-medium hover:underline">
        <ArrowLeft size={16} /> Use a different account
      </Link>
    </>
  );
}

function PasswordStep({ next, notice, showDemoHint, initial }: { next: string; notice?: string; showDemoHint?: boolean; initial?: FormState }) {
  const [state, action] = useActionState<FormState, FormData>(loginAction, initial ?? {});
  if (state.values?.mfa_token) {
    return <CodeStep next={next} email={state.values.email ?? ""} mfaToken={state.values.mfa_token} />;
  }
  return (
    <>
      <h1 className="text-[36px] leading-tight font-normal tracking-[-0.03em]">Welcome back</h1>
      <p className="mt-2 text-[15px] text-muted">Sign in to your Lanewise workspace.</p>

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
            <Link href="/forgot-password" className="text-[13px] font-medium text-brand hover:underline">
              Forgot password?
            </Link>
          }
        >
          <PasswordInput name="password" autoComplete="current-password" required />
        </Field>
        <SubmitButton pendingText="Signing in…">Sign in</SubmitButton>
      </form>

      <p className="mt-6 text-center text-[14px] text-muted">
        New to Lanewise?{" "}
        <Link href="/signup" className="font-medium text-ink hover:underline">
          Create a workspace
        </Link>
      </p>

      {showDemoHint && (
        <p className="mt-8 rounded-xl bg-panel px-4 py-3 text-[12.5px] leading-relaxed text-muted">
          <span className="font-medium text-ink-2">Local demo.</span> Run the seed script, then sign in as{" "}
          <span className="font-mono">demo@bayline.example.com</span>. The password is in{" "}
          <span className="font-mono">backend/app/scripts/seed.py</span>.
        </p>
      )}
    </>
  );
}

export function LoginForm({ next, notice, showDemoHint }: { next: string; notice?: string; showDemoHint: boolean }) {
  return <PasswordStep next={next} notice={notice} showDemoHint={showDemoHint} />;
}
