"use client";

import { useActionState } from "react";

import { CodeInput } from "@/components/CodeInput";
import { Field, Notice, PasswordInput, SubmitButton, TextInput, type FormState } from "@/components/forms";
import { CompanyMark } from "@/components/ui";
import { roleLabel } from "@/lib/roles";

import { acceptInviteAction } from "../../actions";

type Invite = { organization_name: string; email: string; role: string; invited_by: string; existing_account: boolean };

export function AcceptInviteForm({ token, invite }: { token: string; invite: Invite }) {
  const [state, action] = useActionState<FormState, FormData>(acceptInviteAction, {});
  const needsCode = state.values?.needs_code === "1";
  return (
    <>
      <CompanyMark name={invite.organization_name} size={52} />
      <h1 className="mt-5 text-[30px] leading-tight font-normal tracking-[-0.03em]">
        Join {invite.organization_name}
      </h1>
      <p className="mt-2 text-[14px] text-muted">
        {invite.invited_by} invited you as <span className="font-medium text-ink">{roleLabel(invite.role)}</span>.
      </p>

      <form action={action} className="mt-8 space-y-5">
        {state.error && <Notice tone="bad">{state.error}</Notice>}
        <input type="hidden" name="token" value={token} />
        <Field label="Email">
          <TextInput value={invite.email} readOnly disabled className="bg-panel text-muted" />
        </Field>
        {invite.existing_account ? (
          <>
            <Notice>You already have a Lanewise account. Enter its password to add this workspace.</Notice>
            <Field label="Password">
              <PasswordInput name="password" autoComplete="current-password" required autoFocus={!needsCode} />
            </Field>
            {needsCode && (
              <>
                <Notice>Your account has two-step verification. Enter a code from your authenticator app.</Notice>
                <CodeInput />
              </>
            )}
            <SubmitButton pendingText="Joining…">Sign in and join</SubmitButton>
          </>
        ) : (
          <>
            <Field label="Your name">
              <TextInput name="name" autoComplete="name" required autoFocus defaultValue={state.values?.name} />
            </Field>
            <Field label="Choose a password" hint="At least 10 characters.">
              <PasswordInput name="password" autoComplete="new-password" required minLength={10} maxLength={128} />
            </Field>
            <SubmitButton pendingText="Creating your account…">Create account and join</SubmitButton>
          </>
        )}
      </form>
    </>
  );
}
