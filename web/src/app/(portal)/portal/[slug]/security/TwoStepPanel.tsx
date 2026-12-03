"use client";

import { Check, Copy, ShieldCheck, ShieldOff } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import type { PortalTwoStep } from "@/lib/portal";

import { portalTwoStepCodesAction, portalTwoStepDisableAction, portalTwoStepEnableAction, portalTwoStepSetupAction } from "../../actions";

const field = "h-10 w-full rounded-xl border border-line bg-white px-3 text-[13px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100";
const primary = "h-10 rounded-full bg-brand px-4 text-[13px] font-medium text-white hover:bg-brand-600 disabled:opacity-60";
const outline = "h-10 rounded-full border border-line-strong bg-white px-4 text-[13px] font-medium hover:bg-panel disabled:opacity-60";

function Codes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-3">
      <p className="text-[13px] font-medium">Save these recovery codes</p>
      <p className="text-[12.5px] text-muted">Each one signs you in once if you don&apos;t have your phone. They won&apos;t be shown again.</p>
      <ul className="grid grid-cols-2 gap-1.5 rounded-2xl bg-panel p-4 font-mono text-[13px]">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <button
          type="button"
          className={`${outline} flex items-center gap-1.5`}
          onClick={async () => {
            await navigator.clipboard.writeText(codes.join("\n")).catch(() => undefined);
            setCopied(true);
          }}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" className={primary} onClick={onDone}>
          I&apos;ve saved them
        </button>
      </div>
    </div>
  );
}

export function TwoStepPanel({ slug, status }: { slug: string; status: PortalTwoStep }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [setup, setSetup] = useState<{ svg: string; secret: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"idle" | "new-codes" | "off">("idle");
  const done = () => {
    setCodes(null);
    setSetup(null);
    setMode("idle");
    setCode("");
    router.refresh();
  };

  if (codes) return <Codes codes={codes} onDone={done} />;

  if (!status.enabled && !setup) {
    return (
      <div className="space-y-3">
        <p className="flex items-center gap-2 text-[13px] text-ink-2">
          <ShieldOff size={16} className="text-muted" /> Off. Your password is all it takes to sign in.
        </p>
        {error && <p className="text-[12.5px] text-bad">{error}</p>}
        <button
          type="button"
          disabled={pending}
          className={primary}
          onClick={() =>
            start(async () => {
              const r = await portalTwoStepSetupAction(slug);
              if (!r.ok) return setError(r.error);
              setError(null);
              setSetup({ svg: r.svg, secret: r.secret });
            })
          }
        >
          Turn on two-step verification
        </button>
      </div>
    );
  }

  if (!status.enabled && setup) {
    return (
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await portalTwoStepEnableAction(slug, code.trim());
            if (!r.ok) return setError(r.error);
            setError(null);
            setCodes(r.codes);
          });
        }}
      >
        <p className="text-[13px] text-ink-2">1. Scan this with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…).</p>
        <div className="flex flex-wrap items-center gap-5">
          {/* SVG drawn on our server from the otpauth:// link (qrcode library). */}
          <div
            className="h-40 w-40 rounded-2xl bg-white p-2 shadow-card [&_svg]:h-full [&_svg]:w-full"
            dangerouslySetInnerHTML={{ __html: setup.svg }}
          />
          <p className="max-w-[260px] text-[12px] text-muted">
            Can&apos;t scan it? Type this key into the app:{" "}
            <span className="mt-1 block font-mono text-[12.5px] break-all text-ink">{setup.secret}</span>
          </p>
        </div>
        <label className="block max-w-[240px]">
          <span className="mb-1 block text-[13px] text-ink-2">2. Enter the 6-digit code it shows</span>
          <input
            required
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]{6,7}"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className={`${field} num tracking-[0.2em]`}
          />
        </label>
        {error && <p className="text-[12.5px] text-bad">{error}</p>}
        <div className="flex gap-2">
          <button type="button" className={outline} onClick={() => setSetup(null)}>
            Cancel
          </button>
          <button type="submit" disabled={pending} className={primary}>
            {pending ? "Checking…" : "Turn on"}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="space-y-4">
      <p className="flex items-center gap-2 text-[13px] text-ok">
        <ShieldCheck size={16} /> On. Signing in needs your password and a code from your phone.
      </p>
      <p className="text-[12.5px] text-muted">
        {status.recovery_codes_left} recovery code{status.recovery_codes_left === 1 ? "" : "s"} left.
        {status.required && " Required for this account, so it stays on."}
      </p>
      {mode === "idle" ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={outline} onClick={() => setMode("new-codes")}>
            New recovery codes
          </button>
          {!status.required && (
            <button type="button" className={`${outline} text-bad`} onClick={() => setMode("off")}>
              Turn off
            </button>
          )}
        </div>
      ) : (
        <form
          className="space-y-3 rounded-2xl bg-panel p-4"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              if (mode === "new-codes") {
                const r = await portalTwoStepCodesAction(slug, code.trim());
                if (!r.ok) return setError(r.error);
                setError(null);
                setCodes(r.codes);
              } else {
                const r = await portalTwoStepDisableAction(slug, password, code.trim());
                if (!r.ok) return setError(r.error);
                setError(null);
                done();
              }
            });
          }}
        >
          <p className="text-[13px] font-medium">
            {mode === "new-codes" ? "New recovery codes (the old ones stop working)" : "Turn off two-step verification"}
          </p>
          {mode === "off" && (
            <label className="block max-w-[280px]">
              <span className="mb-1 block text-[12px] text-muted">Password</span>
              <input
                required
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={field}
              />
            </label>
          )}
          <label className="block max-w-[280px]">
            <span className="mb-1 block text-[12px] text-muted">Code from your app, or a recovery code</span>
            <input required autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} className={field} />
          </label>
          {error && <p className="text-[12.5px] text-bad">{error}</p>}
          <div className="flex gap-2">
            <button
              type="button"
              className={outline}
              onClick={() => {
                setMode("idle");
                setError(null);
              }}
            >
              Cancel
            </button>
            <button type="submit" disabled={pending} className={primary}>
              {mode === "new-codes" ? "Show new codes" : "Turn off"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
