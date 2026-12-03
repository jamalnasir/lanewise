"use client";

import { useActionState } from "react";

import { CodeInput } from "@/components/CodeInput";
import { Field, Notice, PasswordInput, SubmitButton, TextInput, type FormState } from "@/components/forms";

import { portalSetPasswordAction } from "../../actions";

export function SetPasswordForm({ token, name, askName, needsCode }: { token: string; name: string; askName: boolean; needsCode: boolean }) {
  const [state, action] = useActionState<FormState, FormData>(portalSetPasswordAction, { values: { name } });
  return (
    <form action={action} className="mt-8 space-y-5">
      {state.error && <Notice tone="bad">{state.error}</Notice>}
      <input type="hidden" name="token" value={token} />
      {askName && (
        <Field label="Your name">
          <TextInput name="name" autoComplete="name" maxLength={160} defaultValue={state.values?.name} />
        </Field>
      )}
      <Field label="Password" hint="At least 10 characters">
        <PasswordInput name="password" autoComplete="new-password" required minLength={10} autoFocus={!askName} />
      </Field>
      <Field label="Password again">
        <PasswordInput name="confirm" autoComplete="new-password" required minLength={10} />
      </Field>
      {needsCode && (
        <div>
          <CodeInput autoFocus={false} />
          <p className="mt-1.5 text-[12px] text-muted">Two-step verification is on, so a code is needed too.</p>
        </div>
      )}
      <SubmitButton pendingText="Saving…">Save and sign in</SubmitButton>
    </form>
  );
}
