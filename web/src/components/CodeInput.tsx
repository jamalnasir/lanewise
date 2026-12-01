"use client";

import { useState } from "react";

import { inputClass } from "@/components/forms";

/**
 * Six-digit authenticator code field, with a switch to a recovery code ("abcde-fghjk").
 * autocomplete="one-time-code" lets phones offer codes from SMS/password managers.
 */
export function CodeInput({ name = "code", autoFocus = true }: { name?: string; autoFocus?: boolean }) {
  const [recovery, setRecovery] = useState(false);
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-[13.5px] font-medium text-ink-2">
        <label htmlFor="code-input">{recovery ? "Recovery code" : "6-digit code"}</label>
        <button
          type="button"
          onClick={() => setRecovery((r) => !r)}
          className="text-[13px] font-medium text-brand hover:underline"
        >
          {recovery ? "Use authenticator app" : "Use a recovery code"}
        </button>
      </div>
      {recovery ? (
        <input
          key="recovery"
          id="code-input"
          name={name}
          required
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder="abcde-fghjk"
          maxLength={11}
          className={`${inputClass} font-mono tracking-wider`}
        />
      ) : (
        <input
          key="totp"
          id="code-input"
          name={name}
          required
          autoFocus={autoFocus}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]{6,7}"
          maxLength={7}
          placeholder="123 456"
          className={`${inputClass} num text-center font-mono text-[22px] tracking-[0.35em]`}
        />
      )}
    </div>
  );
}
