"use client";

import { ArrowLeft, MailCheck } from "lucide-react";
import Link from "next/link";
import { useActionState } from "react";

import { Field, Notice, SubmitButton, TextInput, type FormState } from "@/components/forms";

import { forgotAction } from "../actions";

export default function ForgotPasswordPage() {
  const [state, action] = useActionState<FormState, FormData>(forgotAction, {});

  if (state.ok) {
    return (
      <>
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand">
          <MailCheck size={22} />
        </span>
        <h1 className="mt-5 text-[28px] leading-tight font-normal tracking-[-0.03em]">Check your email</h1>
        <p className="mt-2 text-[14px] text-muted">
          If <span className="font-medium text-ink">{state.values?.email}</span> has a Lanewise account, a link to
          reset the password is on its way. It expires in 30 minutes.
        </p>
        {process.env.NODE_ENV !== "production" && (
          <p className="mt-5 rounded-xl bg-panel px-4 py-3 text-[12px] text-muted">
            Local development: emails go to MailCatch, inbox <span className="font-mono">lanewise</span> (a copy is
            also in the{" "}
            <Link href="/dev/mailbox" className="font-medium text-brand hover:underline">
              dev mailbox
            </Link>
            ).
          </p>
        )}
        <Link href="/login" className="mt-8 inline-flex items-center gap-2 text-[13px] font-medium hover:underline">
          <ArrowLeft size={16} /> Back to sign in
        </Link>
      </>
    );
  }

  return (
    <>
      <h1 className="text-[32px] leading-tight font-normal tracking-[-0.03em]">Reset your password</h1>
      <p className="mt-2 text-[14px] text-muted">Enter your work email and we&apos;ll send you a reset link.</p>
      <form action={action} className="mt-8 space-y-5">
        {state.error && <Notice tone="bad">{state.error}</Notice>}
        <Field label="Work email">
          <TextInput name="email" type="email" autoComplete="email" required autoFocus defaultValue={state.values?.email} />
        </Field>
        <SubmitButton pendingText="Sending…">Send reset link</SubmitButton>
      </form>
      <Link href="/login" className="mt-6 inline-flex items-center gap-2 self-center text-[13px] font-medium hover:underline">
        <ArrowLeft size={16} /> Back to sign in
      </Link>
    </>
  );
}
