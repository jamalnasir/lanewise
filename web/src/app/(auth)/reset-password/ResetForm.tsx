"use client";

import Link from "next/link";
import { useActionState } from "react";

import { Field, Notice, PasswordInput, SubmitButton, type FormState } from "@/components/forms";

import { resetAction } from "../actions";

export function ResetForm({ token }: { token: string }) {
  const [state, action] = useActionState<FormState, FormData>(resetAction, {});
  const expired = state.error?.includes("expired");
  return (
    <>
      <h1 className="text-[36px] leading-tight font-normal tracking-[-0.03em]">Choose a new password</h1>
      <p className="mt-2 text-[15px] text-muted">You&apos;ll be signed out of all other devices.</p>
      <form action={action} className="mt-8 space-y-5">
        {state.error && (
          <Notice tone="bad">
            {state.error}{" "}
            {expired && (
              <Link href="/forgot-password" className="font-medium underline">
                Request a new link
              </Link>
            )}
          </Notice>
        )}
        <input type="hidden" name="token" value={token} />
        <Field label="New password" hint="At least 10 characters.">
          <PasswordInput name="password" autoComplete="new-password" required minLength={10} maxLength={128} autoFocus />
        </Field>
        <Field label="Confirm new password">
          <PasswordInput name="confirm" autoComplete="new-password" required minLength={10} maxLength={128} />
        </Field>
        <SubmitButton pendingText="Saving…">Update password</SubmitButton>
      </form>
    </>
  );
}
