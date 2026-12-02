"use client";

import clsx from "clsx";
import { CheckCircle2, FlaskConical, Lock, Plug, Plus, TriangleAlert, X } from "lucide-react";
import { useEffect, useState, useTransition, type FormEvent } from "react";

import { CarrierMark } from "@/components/carriers";
import { inputClass, Notice, PasswordInput } from "@/components/forms";
import { SettingsActions } from "@/components/settings/SettingsTopbar";
import { SettingsCard, SettingsHeader } from "@/components/settings/ui";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Button, Pill } from "@/components/ui";
import type { CarrierAccount, CarrierAccounts } from "@/lib/api";
import { timeAgo } from "@/lib/format";

import { connectCarrierAction, disconnectCarrierAction, testCarrierAction } from "./actions";

type CarrierCode = "ups" | "fedex" | "usps" | "dhl";

const CARRIERS: Record<
  CarrierCode,
  {
    name: string;
    portal: string;
    apis: string;
    accountLabel: string;
    accountHint: string;
    keyLabel: string;
    secretLabel: string;
    note?: string;
  }
> = {
  ups: {
    name: "UPS",
    portal: "developer.ups.com",
    apis: "the Rating, Shipping and Tracking APIs",
    accountLabel: "UPS shipper number",
    accountHint: "6 characters, on your UPS invoices",
    keyLabel: "Client ID",
    secretLabel: "Client secret",
  },
  fedex: {
    name: "FedEx",
    portal: "developer.fedex.com",
    apis: "the Rates and Transit Times, Ship and Track APIs",
    accountLabel: "FedEx account number",
    accountHint: "9 digits, on your FedEx invoices",
    keyLabel: "API key",
    secretLabel: "Secret key",
  },
  usps: {
    name: "USPS",
    portal: "developers.usps.com",
    apis: "the Domestic and International Prices and Labels, Payments and Tracking APIs",
    accountLabel: "EPS account number",
    accountHint: "Your Enterprise Payment System account, which pays for labels",
    keyLabel: "Consumer key",
    secretLabel: "Consumer secret",
    note:
      "Ships from the US, to the US or abroad (international labels carry the customs declaration). " +
      "Sandbox uses USPS's test environment (TEM).",
  },
  dhl: {
    name: "DHL Express",
    portal: "developer.dhl.com",
    apis: "the MyDHL API",
    accountLabel: "DHL Express account number",
    accountHint: "9 digits, from your DHL Express agreement",
    keyLabel: "API key",
    secretLabel: "API secret",
    note:
      "International labels carry the customs declaration. DHL has no void: " +
      "an unused label is simply never scanned or billed.",
  },
};

const CODES = Object.keys(CARRIERS) as CarrierCode[];

function ConnectDialog({ initial, onClose }: { initial: CarrierCode; onClose: () => void }) {
  const [carrier, setCarrier] = useState<CarrierCode>(initial);
  const c = CARRIERS[carrier];
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const get = (k: string) => String(f.get(k) ?? "").trim();
    setError(null);
    start(async () => {
      const r = await connectCarrierAction({
        carrier,
        name: get("name"),
        account_number: get("account_number"),
        environment: get("environment") as "sandbox" | "production",
        client_id: get("client_id"),
        client_secret: get("client_secret"),
        label_format: get("label_format") as "PDF" | "ZPL",
        track_client_id: get("track_client_id"),
        track_client_secret: get("track_client_secret"),
        crid: get("crid"),
        mid: get("mid"),
        manifest_mid: get("manifest_mid"),
      });
      if (r.ok) {
        toast(r.message, "Its rates now appear when you buy labels.");
        onClose();
      } else setError(r.error);
    });
  };

  const field = (label: string, input: React.ReactNode, hint?: string) => (
    <label className="block">
      <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{label}</span>
      {input}
      {hint && <span className="mt-1 block text-[12px] text-muted">{hint}</span>}
    </label>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-labelledby="connect-title">
      <button className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <form
        key={carrier}
        onSubmit={submit}
        className="relative max-h-[calc(100dvh-2rem)] w-full max-w-[560px] space-y-4 overflow-y-auto rounded-[28px] bg-white p-7 shadow-pop"
      >
        <div className="flex items-start gap-4">
          <CarrierMark carrier={carrier} />
          <div className="flex-1">
            <h2 id="connect-title" className="text-[20px] font-medium tracking-[-0.02em]">
              Connect {c.name}
            </h2>
            <p className="text-[13px] text-muted">
              Use your {c.name} account number and an app from{" "}
              <a
                href={`https://${c.portal}`}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-brand hover:underline"
              >
                {c.portal}
              </a>{" "}
              (needs {c.apis}).
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-2 hover:bg-panel" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div role="radiogroup" aria-label="Carrier" className="grid grid-cols-4 gap-1 rounded-2xl bg-panel p-1">
          {CODES.map((code) => (
            <button
              key={code}
              type="button"
              role="radio"
              aria-checked={code === carrier}
              onClick={() => {
                setCarrier(code);
                setError(null);
              }}
              className={clsx(
                "flex items-center justify-center gap-2 rounded-xl px-2 py-2 text-[12.5px]",
                code === carrier ? "bg-white font-medium text-ink shadow-card" : "text-ink-2 hover:bg-white/60",
              )}
            >
              <CarrierMark carrier={code} size={22} className="!rounded-md" />
              {CARRIERS[code].name.replace(" Express", "")}
            </button>
          ))}
        </div>

        {error && <Notice tone="bad">{error}</Notice>}
        {c.note && <p className="text-[12px] text-muted">{c.note}</p>}

        <div className="grid grid-cols-2 gap-4">
          {field(
            "Name",
            <input name="name" required maxLength={80} defaultValue={c.name} className={inputClass} />,
            `Shown to your team, e.g. ${c.name} – Oakland DC`,
          )}
          {field(
            c.accountLabel,
            <input name="account_number" required minLength={6} maxLength={40} className={`${inputClass} font-mono uppercase`} />,
            c.accountHint,
          )}
          {field(
            c.keyLabel,
            <input name="client_id" required autoComplete="off" spellCheck={false} className={`${inputClass} font-mono`} />,
          )}
          {field(c.secretLabel, <PasswordInput name="client_secret" required autoComplete="off" className="font-mono" />)}
          {field(
            "Environment",
            <select name="environment" defaultValue="sandbox" className={inputClass}>
              <option value="sandbox">Sandbox (testing, no charges)</option>
              <option value="production">Production (real labels, billed)</option>
            </select>,
          )}
          {field(
            "Label format",
            <select name="label_format" defaultValue="PDF" className={inputClass}>
              <option value="PDF">PDF, 4×6 (any printer)</option>
              <option value="ZPL">ZPL (Zebra thermal printers)</option>
            </select>,
          )}
        </div>

        {carrier === "usps" && (
          <div className="grid grid-cols-3 gap-4">
            {field(
              "CRID",
              <input name="crid" required maxLength={20} inputMode="numeric" className={`${inputClass} font-mono`} />,
              "Customer Registration ID",
            )}
            {field(
              "Mailer ID (MID)",
              <input name="mid" required maxLength={20} inputMode="numeric" className={`${inputClass} font-mono`} />,
            )}
            {field(
              "Manifest MID",
              <input name="manifest_mid" maxLength={20} inputMode="numeric" className={`${inputClass} font-mono`} />,
              "Optional; defaults to the MID",
            )}
          </div>
        )}

        {carrier === "fedex" && (
          <details className="rounded-xl bg-panel px-3.5 py-2.5 text-[12.5px]">
            <summary className="cursor-pointer font-medium text-ink-2">Separate Track API keys (optional)</summary>
            <p className="mt-1.5 text-[12px] text-muted">
              FedEx sometimes puts the Track API in its own project with its own keys. Leave these empty if one project
              has all three APIs.
            </p>
            <div className="mt-3 grid grid-cols-2 gap-4">
              {field(
                "Track API key",
                <input name="track_client_id" autoComplete="off" spellCheck={false} className={`${inputClass} font-mono`} />,
              )}
              {field("Track secret key", <PasswordInput name="track_client_secret" autoComplete="off" className="font-mono" />)}
            </div>
          </details>
        )}

        <p className="flex items-start gap-2 rounded-xl bg-panel px-3.5 py-2.5 text-[12px] text-ink-2">
          <Lock size={15} className="mt-0.5 shrink-0 text-ok" />
          Lanewise checks these credentials with {c.name} before saving, stores them encrypted in your company&apos;s
          database, and never shows the secret again.
        </p>

        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={pending}>
            <Plug size={16} /> {pending ? `Checking with ${c.name}…` : "Connect"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function AccountCard({ a, canManage }: { a: CarrierAccount; canManage: boolean }) {
  const tz = useTimeZone();
  const [pending, start] = useTransition();
  const run = (fn: () => ReturnType<typeof testCarrierAction>) =>
    start(async () => {
      const r = await fn();
      toast(r.ok ? r.message : "Couldn't do that", r.ok ? undefined : r.error);
    });
  return (
    <SettingsCard className={clsx(pending && "opacity-60")}>
      <div className="flex items-start justify-between gap-3">
        <CarrierMark carrier={a.carrier} size={40} className="!rounded-xl" />
        {a.last_error ? (
          <Pill tone="warn" icon={<TriangleAlert size={13} />}>
            Needs attention
          </Pill>
        ) : (
          <Pill tone="ok" icon={<CheckCircle2 size={13} />}>
            Connected
          </Pill>
        )}
      </div>
      <div className="leading-tight">
        <p className="flex items-center gap-2 text-[13px] font-medium">
          {a.name}
          <span className={clsx("rounded-full px-2 py-0.5 text-[11px] font-medium", a.environment === "production" ? "bg-ok-bg text-ok" : "bg-warn-bg text-warn")}>
            {a.environment === "production" ? "Production" : "Sandbox"}
          </span>
        </p>
        <p className="mt-0.5 text-[12px] text-muted">{CARRIERS[a.carrier as CarrierCode]?.name ?? a.carrier.toUpperCase()} · live rates and labels</p>
      </div>
      <p className="text-[13px] text-ink-2">
        {a.carrier === "ups" ? "Shipper" : a.carrier === "usps" ? "EPS account" : "Account"} <span className="font-mono text-[12px]">{a.account_number_masked}</span> ·{" "}
        {a.label_format} labels
      </p>
      {a.last_error && <p className="text-[12px] text-bad">{a.last_error}</p>}
      <div className="mt-auto flex items-center justify-between gap-3 border-t border-line pt-3 text-[12px]">
        <span className={a.last_error ? "text-warn" : "text-muted"}>Checked {timeAgo(a.last_verified_at, tz).toLowerCase()}</span>
        {canManage && (
          <span className="flex items-center gap-3">
            <button
              type="button"
              disabled={pending}
              className="font-medium text-muted hover:text-bad disabled:opacity-50"
              onClick={() => {
                if (confirm(`Disconnect ${a.name}? Existing labels stay valid; new rates won't include it.`)) {
                  run(() => disconnectCarrierAction(a.id));
                }
              }}
            >
              Disconnect
            </button>
            <button type="button" disabled={pending} className="font-medium text-ink hover:text-brand disabled:opacity-50" onClick={() => run(() => testCarrierAction(a.id))}>
              {a.last_error ? "Test again" : "Test connection"}
            </button>
          </span>
        )}
      </div>
    </SettingsCard>
  );
}

function AvailableCard({ code, canManage, onConnect }: { code: CarrierCode; canManage: boolean; onConnect: () => void }) {
  const c = CARRIERS[code];
  return (
    <SettingsCard>
      <div className="flex items-start justify-between gap-3">
        <CarrierMark carrier={code} size={40} className="!rounded-xl" />
        <Pill tone="neutral" icon={<Plus size={13} />}>
          Available
        </Pill>
      </div>
      <div className="leading-tight">
        <p className="text-[13px] font-medium">{c.name}</p>
        <p className="mt-0.5 text-[12px] text-muted">Your own {c.name} account</p>
      </div>
      <p className="text-[13px] text-ink-2">Live rates on every shipment and labels billed to your account.</p>
      <div className="mt-auto flex items-center justify-between gap-3 border-t border-line pt-3 text-[12px]">
        <span className="text-muted">Not connected</span>
        {canManage ? (
          <button type="button" onClick={onConnect} className="font-medium text-brand hover:underline">
            Connect
          </button>
        ) : (
          <span className="text-faint">Owners and admins connect carriers</span>
        )}
      </div>
    </SettingsCard>
  );
}

export function CarriersManager({ data, canManage }: { data: CarrierAccounts; canManage: boolean }) {
  const [connecting, setConnecting] = useState<CarrierCode | null>(null);
  const connected = new Set(data.accounts.map((a) => a.carrier));
  const available = CODES.filter((code) => !connected.has(code));
  const attention = data.accounts.filter((a) => a.last_error).length;
  return (
    <>
      {canManage && (
        <SettingsActions>
          <Button variant="primary" className="h-10" onClick={() => setConnecting(available[0] ?? "ups")}>
            <Plus size={16} /> Connect carrier
          </Button>
        </SettingsActions>
      )}
      <SettingsHeader
        title="Carriers"
        subtitle="Your own carrier accounts. Their live rates appear on every shipment, and labels are billed to them."
        badges={
          <>
            <Pill tone={data.accounts.length ? "ok" : "neutral"} icon={<CheckCircle2 size={13} />}>
              {data.accounts.length} connected
            </Pill>
            {attention > 0 && (
              <Pill tone="warn" icon={<TriangleAlert size={13} />}>
                {attention} need{attention === 1 ? "s" : ""} attention
              </Pill>
            )}
          </>
        }
      />

      <div className="grid gap-5 md:grid-cols-2 2xl:grid-cols-3">
        {data.accounts.map((a) => (
          <AccountCard key={a.id} a={a} canManage={canManage} />
        ))}
        {available.map((code) => (
          <AvailableCard key={code} code={code} canManage={canManage} onConnect={() => setConnecting(code)} />
        ))}
      </div>

      {data.test_carriers_enabled && (
        <p className="mt-5 flex items-start gap-2.5 rounded-3xl bg-panel px-5 py-4 text-[12.5px] text-ink-2">
          <FlaskConical size={16} className="mt-0.5 shrink-0 text-brand" />
          <span>
            <span className="font-medium">Test carriers are on</span> (local development). Swiftline, BayLink and
            Pacific give made-up prices and print labels marked &quot;TEST LABEL&quot;. They&apos;re never available in
            production.
          </span>
        </p>
      )}

      <p className="mt-4 flex items-center gap-1.5 text-[12px] text-muted">
        <Lock size={13} className="text-ok" /> Credentials are checked with the carrier before saving and stored encrypted in your company&apos;s database.
      </p>

      {connecting && <ConnectDialog initial={connecting} onClose={() => setConnecting(null)} />}
    </>
  );
}
