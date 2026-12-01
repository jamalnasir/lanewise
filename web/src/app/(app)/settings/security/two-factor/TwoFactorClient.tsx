"use client";

import clsx from "clsx";
import { Check, Copy, Download, KeyRound, RefreshCw, ShieldCheck, ShieldOff, Smartphone } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent, type ReactNode } from "react";

import { CodeInput } from "@/components/CodeInput";
import { inputClass, Notice, PasswordInput } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Button, Pill } from "@/components/ui";
import type { TwoFactorStatus } from "@/lib/api";
import { fmtDateWith } from "@/lib/format";

import { disableAction, enableAction, regenerateCodesAction, startSetupAction } from "./actions";

const card = "rounded-3xl bg-panel p-6";

function Step({ n, title, active, done, children }: { n: number; title: string; active: boolean; done: boolean; children?: ReactNode }) {
  return (
    <section className={clsx(card, !active && !done && "opacity-50")}>
      <div className="flex items-center gap-3">
        <span
          className={clsx(
            "num flex h-8 w-8 items-center justify-center rounded-xl text-[13px] font-semibold",
            done ? "bg-ok text-white" : "bg-ink text-white",
          )}
        >
          {done ? <Check size={15} strokeWidth={3} /> : n}
        </span>
        <p className="text-[16.5px] font-medium">{title}</p>
      </div>
      {active && <div className="mt-5">{children}</div>}
    </section>
  );
}

/* ---------------------------------------------------------------- recovery codes */

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  const text = `Lanewise recovery codes\nEach code works once. Keep them somewhere safe.\n\n${codes.join("\n")}\n`;
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "lanewise-recovery-codes.txt" });
    a.click();
    URL.revokeObjectURL(url);
    setSaved(true);
  };
  return (
    <div>
      <p className="text-[14.5px] text-ink-2">
        If you lose your phone, each of these codes signs you in once. They&apos;re shown only now: store them in your
        password manager or print them.
      </p>
      <ol className="mt-4 grid grid-cols-2 gap-2 rounded-2xl bg-white p-4 font-mono text-[15px] shadow-card">
        {codes.map((c) => (
          <li key={c} className="rounded-lg px-2 py-1.5 tracking-wider">
            {c}
          </li>
        ))}
      </ol>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={async () => {
            await navigator.clipboard.writeText(codes.join("\n"));
            setSaved(true);
            toast("Recovery codes copied");
          }}
        >
          <Copy size={15} /> Copy
        </Button>
        <Button size="sm" onClick={download}>
          <Download size={15} /> Download .txt
        </Button>
      </div>
      <label className="mt-5 flex items-center gap-2.5 text-[14px]">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} className="h-[18px] w-[18px] accent-brand" />
        I&apos;ve saved my recovery codes
      </label>
      <Button variant="primary" className="mt-4" disabled={!saved} onClick={onDone}>
        Done
      </Button>
    </div>
  );
}

/* ---------------------------------------------------------------- setup */

export function SetupWizard() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [qr, setQr] = useState<{ svg: string; secret: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const step = codes ? 3 : qr ? 2 : 1;

  const begin = () =>
    start(async () => {
      setError(null);
      const r = await startSetupAction();
      if (r.ok) setQr({ svg: r.svg, secret: r.secret });
      else setError(r.error);
    });

  const confirm = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get("code") ?? "");
    start(async () => {
      setError(null);
      const r = await enableAction(code);
      if (r.ok) setCodes(r.codes);
      else setError(r.error);
    });
  };

  return (
    <div className="space-y-4">
      {error && <Notice tone="bad">{error}</Notice>}

      <Step n={1} title="Get an authenticator app" active={step === 1} done={step > 1}>
        <div className="flex items-center gap-5">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white text-brand shadow-card">
            <Smartphone size={24} />
          </span>
          <p className="max-w-[560px] flex-1 text-[14.5px] text-ink-2">
            Any authenticator app works: Google Authenticator, Microsoft Authenticator, 1Password, Authy or Bitwarden.
            Install one on your phone, then continue.
          </p>
          <Button variant="primary" onClick={begin} disabled={pending}>
            <ShieldCheck size={17} /> {pending ? "Preparing…" : "Set up"}
          </Button>
        </div>
      </Step>

      <Step n={2} title="Scan the code and enter the 6 digits" active={step === 2} done={step > 2}>
        {qr && (
          <div className="grid grid-cols-[220px_1fr] gap-8">
            <div>
              {/* SVG generated on our server from the otpauth:// link (qrcode library). */}
              <div
                className="rounded-2xl bg-white p-4 shadow-card [&>svg]:h-auto [&>svg]:w-full"
                role="img"
                aria-label="QR code for your authenticator app"
                dangerouslySetInnerHTML={{ __html: qr.svg }}
              />
              <p className="mt-3 text-[12.5px] text-muted">Can&apos;t scan? Enter this key in the app instead:</p>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(qr.secret);
                  toast("Setup key copied");
                }}
                className="mt-1.5 w-full rounded-xl bg-white px-3 py-2 text-left font-mono text-[12.5px] leading-relaxed tracking-wider break-all shadow-card hover:bg-brand-50"
                title="Copy setup key"
              >
                {qr.secret.match(/.{1,4}/g)?.join(" ")}
              </button>
            </div>
            <form onSubmit={confirm} className="max-w-[360px] space-y-4">
              <p className="text-[14.5px] text-ink-2">
                Open your authenticator app, add an account by scanning this QR code, then type the 6-digit code it shows
                for <span className="font-medium">Lanewise</span>.
              </p>
              <label className="block">
                <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">6-digit code</span>
                <input
                  name="code"
                  required
                  autoFocus
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9 ]{6,7}"
                  maxLength={7}
                  placeholder="123 456"
                  className={`${inputClass} num text-center font-mono text-[22px] tracking-[0.35em]`}
                />
              </label>
              <Button type="submit" variant="primary" disabled={pending} className="w-full">
                {pending ? "Checking…" : "Verify and turn on"}
              </Button>
            </form>
          </div>
        )}
      </Step>

      <Step n={3} title="Save your recovery codes" active={step === 3} done={false}>
        {codes && (
          <RecoveryCodes
            codes={codes}
            onDone={() => {
              toast("Two-step verification is on", "You'll be asked for a code each time you sign in.");
              router.push("/settings/security");
              router.refresh();
            }}
          />
        )}
      </Step>
    </div>
  );
}

/* ---------------------------------------------------------------- manage */

export function ManageTwoFactor({ status }: { status: TwoFactorStatus }) {
  const tz = useTimeZone();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [mode, setMode] = useState<"idle" | "regenerate" | "disable">("idle");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const since = status.enabled_at
    ? fmtDateWith(status.enabled_at, tz, { month: "long", day: "numeric", year: "numeric" })
    : "";
  const locked = status.required_by.length > 0;

  if (codes) {
    return (
      <section className={card}>
        <p className="mb-4 text-[16.5px] font-medium">New recovery codes</p>
        <RecoveryCodes
          codes={codes}
          onDone={() => {
            setCodes(null);
            setMode("idle");
            router.refresh();
          }}
        />
      </section>
    );
  }

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const code = String(form.get("code") ?? "");
    start(async () => {
      setError(null);
      if (mode === "regenerate") {
        const r = await regenerateCodesAction(code);
        if (r.ok) setCodes(r.codes);
        else setError(r.error);
      } else {
        const r = await disableAction(String(form.get("password") ?? ""), code);
        if (r.ok) {
          toast("Two-step verification is off");
          router.push("/settings/security");
          router.refresh();
        } else setError(r.error);
      }
    });
  };

  return (
    <div className="space-y-4">
      <section className={clsx(card, "flex items-center gap-5")}>
        <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-ok text-white">
          <ShieldCheck size={24} />
        </span>
        <div className="flex-1">
          <p className="text-[16.5px] font-medium">Two-step verification is on</p>
          <p className="text-[14px] text-muted">
            Since {since} · authenticator app ·{" "}
            <span className={status.recovery_codes_remaining <= 3 ? "font-medium text-warn" : ""}>
              {status.recovery_codes_remaining} recovery code{status.recovery_codes_remaining === 1 ? "" : "s"} left
            </span>
          </p>
        </div>
        <Pill tone="ok" icon={<Check size={13} />}>
          On
        </Pill>
      </section>

      <div className="grid grid-cols-2 gap-4">
        <section className={card}>
          <div className="flex items-center gap-2.5">
            <KeyRound size={18} className="text-brand" />
            <p className="text-[16px] font-medium">Recovery codes</p>
          </div>
          <p className="mt-2 text-[14px] text-muted">
            Lost a code list, or running low? New codes replace all the old ones.
          </p>
          <Button size="sm" className="mt-4" onClick={() => { setMode("regenerate"); setError(null); }}>
            <RefreshCw size={15} /> Get new codes
          </Button>
        </section>
        <section className={card}>
          <div className="flex items-center gap-2.5">
            <ShieldOff size={18} className="text-bad" />
            <p className="text-[16px] font-medium">Turn off</p>
          </div>
          <p className="mt-2 text-[14px] text-muted">
            {locked
              ? `${status.required_by.join(", ")} requires two-step verification, so it can't be turned off.`
              : "Your account will be protected by your password only."}
          </p>
          {!locked && (
            <Button size="sm" className="mt-4" onClick={() => { setMode("disable"); setError(null); }}>
              Turn off…
            </Button>
          )}
        </section>
      </div>

      {mode !== "idle" && (
        <form onSubmit={submit} className={clsx(card, "max-w-[460px] space-y-4")}>
          <p className="text-[16px] font-medium">
            {mode === "regenerate" ? "Confirm it's you" : "Turn off two-step verification"}
          </p>
          {error && <Notice tone="bad">{error}</Notice>}
          {mode === "disable" && (
            <label className="block">
              <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">Password</span>
              <PasswordInput name="password" autoComplete="current-password" required />
            </label>
          )}
          <CodeInput autoFocus={mode === "regenerate"} />
          <div className="flex gap-2">
            <Button type="button" onClick={() => setMode("idle")}>
              Cancel
            </Button>
            <Button type="submit" variant={mode === "disable" ? "dark" : "primary"} disabled={pending}>
              {pending ? "Checking…" : mode === "regenerate" ? "Show new codes" : "Turn off"}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
