"use client";

import Link from "next/link";
import { useActionState } from "react";

import { Field, Notice, PasswordInput, SubmitButton, TextInput, type FormState } from "@/components/forms";

import { signupAction } from "../actions";

export default function SignupPage() {
  const [state, action] = useActionState<FormState, FormData>(signupAction, {});
  const v = state.values ?? {};
  return (
    <>
      <h1 className="text-[36px] leading-tight font-normal tracking-[-0.03em]">Create your workspace</h1>
      <p className="mt-2 text-[15px] text-muted">
        Your company gets its own workspace and its own database. Invite your team once you&apos;re in.
      </p>

      <form action={action} className="mt-8 space-y-5">
        {state.error && <Notice tone="bad">{state.error}</Notice>}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Your name">
            <TextInput name="name" autoComplete="name" required autoFocus defaultValue={v.name} />
          </Field>
          <Field label="Company">
            <TextInput name="company_name" autoComplete="organization" required defaultValue={v.company_name} />
          </Field>
        </div>
        <Field label="Work email">
          <TextInput
            name="email"
            type="email"
            autoComplete="email"
            required
            defaultValue={v.email}
            placeholder="you@company.com"
          />
        </Field>
        <Field label="Password" hint="At least 10 characters. A short sentence works well.">
          <PasswordInput name="password" autoComplete="new-password" required minLength={10} maxLength={128} />
        </Field>
        <SubmitButton pendingText="Setting up your workspace…">Create workspace</SubmitButton>
        <p className="text-center text-[12.5px] text-muted">
          By continuing you agree to the Lanewise Terms and Privacy Policy.
        </p>
      </form>

      <p className="mt-6 text-center text-[14px] text-muted">
        Already have an account?{" "}
        <Link href="/login" className="font-medium text-ink hover:underline">
          Sign in
        </Link>
      </p>
    </>
  );
}
