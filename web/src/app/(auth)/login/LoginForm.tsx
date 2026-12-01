"use client";

import Link from "next/link";
import { useActionState } from "react";

import { Field, Notice, PasswordInput, SubmitButton, TextInput, type FormState } from "@/components/forms";

import { loginAction } from "../actions";

export function LoginForm({ next, notice, showDemoHint }: { next: string; notice?: string; showDemoHint: boolean }) {
  const [state, action] = useActionState<FormState, FormData>(loginAction, {});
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
