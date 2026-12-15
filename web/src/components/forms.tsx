"use client";

import clsx from "clsx";
import { AlertTriangle, CheckCircle2, Eye, EyeOff, Info } from "lucide-react";
import { useState, type ComponentProps, type ReactNode } from "react";
import { useFormStatus } from "react-dom";

export const inputClass =
  "h-10 w-full rounded-lg border border-line-strong bg-white px-3 text-[14px] outline-none transition placeholder:text-faint focus:border-brand focus:ring-2 focus:ring-brand-100 aria-[invalid=true]:border-bad";

export function Field({
  label,
  hint,
  aside,
  children,
}: {
  label: string;
  hint?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 flex items-center justify-between text-[12.5px] font-medium text-ink-2">
        {label}
        {aside}
      </span>
      {children}
      {hint && <span className="mt-1.5 block text-[12px] text-muted">{hint}</span>}
    </label>
  );
}

export function TextInput(props: ComponentProps<"input">) {
  return <input {...props} className={clsx(inputClass, props.className)} />;
}

export function PasswordInput(props: Omit<ComponentProps<"input">, "type">) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input {...props} type={show ? "text" : "password"} className={clsx(inputClass, "pr-12", props.className)} />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        className="absolute top-1/2 right-2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-muted hover:bg-panel hover:text-ink"
        aria-label={show ? "Hide password" : "Show password"}
      >
        {show ? <EyeOff size={17} /> : <Eye size={17} />}
      </button>
    </div>
  );
}

export function SubmitButton({ children, pendingText }: { children: ReactNode; pendingText: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand text-[14px] font-medium text-white shadow-[0_8px_20px_-8px_color-mix(in_srgb,var(--color-brand)_70%,transparent)] transition hover:bg-brand-600 disabled:opacity-60"
    >
      {pending ? pendingText : children}
    </button>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "ok" | "bad"; children: ReactNode }) {
  const styles = {
    info: "bg-info-bg text-brand",
    ok: "bg-ok-bg text-ok",
    bad: "bg-bad-bg text-bad",
  }[tone];
  const Icon = tone === "bad" ? AlertTriangle : tone === "ok" ? CheckCircle2 : Info;
  return (
    <div role={tone === "bad" ? "alert" : "status"} className={clsx("flex items-start gap-2.5 rounded-xl px-4 py-3 text-[13px]", styles)}>
      <Icon size={17} className="mt-0.5 shrink-0" />
      <div>{children}</div>
    </div>
  );
}

export type FormState = { error?: string; ok?: boolean; values?: Record<string, string> };
