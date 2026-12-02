"use client";

import clsx from "clsx";
import { Ban, Check, Copy, Download, ExternalLink, FileText, ListOrdered, Printer, RefreshCw, Tag, TriangleAlert, Wallet } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";

import { CarrierMark, carrierTrackingLink } from "@/components/carriers";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Button, Pill } from "@/components/ui";
import type { Quote, Rates, Shipment } from "@/lib/api";
import { fmtTime } from "@/lib/format";

import { buyLabelAction, getRatesAction, refreshTrackingAction, voidLabelAction } from "./actions";

const money = (amount: string | number, currency = "USD") =>
  new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(amount));

function CarrierBadge({ carrier }: { carrier: string }) {
  return <CarrierMark carrier={carrier} size={36} />;
}

function RatesPicker({ shipmentId, canBuy, customsMissing }: { shipmentId: string; canBuy: boolean; customsMissing: boolean }) {
  const [rates, setRates] = useState<Rates | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Quote | null>(null);
  const [pending, start] = useTransition();
  // One key per purchase attempt: a double click or retry never buys two labels.
  const [idemKey, setIdemKey] = useState(() => crypto.randomUUID());

  const load = () =>
    start(async () => {
      setError(null);
      const r = await getRatesAction(shipmentId);
      if (r.ok) {
        setRates(r.rates);
        // A shipping rule's recommendation is picked for you; otherwise the first (cheapest) quote.
        setPicked(r.rates.quotes.find((q) => q.recommended) ?? r.rates.quotes[0] ?? null);
      } else setError(r.error);
    });

  const buy = () => {
    if (!picked) return;
    start(async () => {
      const r = await buyLabelAction(
        shipmentId,
        { carrier_account_id: picked.carrier_account_id ?? null, carrier: picked.carrier, service_code: picked.service_code },
        idemKey,
      );
      if (r.ok) {
        toast("Label created", `${picked.carrier_name} · ${picked.service}`);
        setRates(null);
        setIdemKey(crypto.randomUUID());
      } else setError(r.error);
    });
  };

  if (!rates) {
    return (
      <div>
        <p className="text-[13px] text-muted">Compare live prices from your carriers, then buy a label.</p>
        {customsMissing && <CustomsNeeded />}
        {error && (
          <p className="mt-3 flex gap-2 rounded-xl bg-warn-bg px-3.5 py-2.5 text-[12.5px] text-warn">
            <TriangleAlert size={16} className="mt-0.5 shrink-0" /> {error}
          </p>
        )}
        <Button variant="primary" className="mt-4 w-full" onClick={load} disabled={pending || !canBuy}>
          <Tag size={16} /> {pending ? "Getting prices…" : "Get rates"}
        </Button>
        {!canBuy && <p className="mt-2 text-[12px] text-muted">Read-only users can&apos;t buy labels.</p>}
      </div>
    );
  }

  return (
    <div>
      {error && (
        <p className="mb-3 flex gap-2 rounded-xl bg-bad-bg px-3.5 py-2.5 text-[12.5px] text-bad">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}
      {rates.rule && (
        <div className="mb-3 flex gap-2.5 rounded-2xl bg-brand-50 px-3.5 py-2.5 text-[12.5px]">
          <ListOrdered size={15} className="mt-0.5 shrink-0 text-brand" />
          <div className="min-w-0">
            <p>
              Shipping rule{" "}
              <Link href="/settings/shipping-rules" className="font-medium text-brand hover:underline">
                {rates.rule.name}
              </Link>
            </p>
            <p className="text-ink-2">{rates.rule.summary}</p>
            {rates.rule.note && <p className="mt-0.5 text-warn">{rates.rule.note}</p>}
          </div>
        </div>
      )}
      <ul className="space-y-2" role="radiogroup" aria-label="Carrier rates">
        {rates.quotes.map((q) => {
          const key = `${q.carrier_account_id ?? q.carrier}:${q.service_code}`;
          const active = picked && `${picked.carrier_account_id ?? picked.carrier}:${picked.service_code}` === key;
          return (
            <li key={key}>
              <button
                role="radio"
                aria-checked={!!active}
                onClick={() => setPicked(q)}
                className={clsx(
                  "flex w-full items-center gap-3 rounded-2xl border bg-white px-3.5 py-3 text-left transition",
                  active ? "border-brand ring-2 ring-brand-100" : "border-line hover:border-line-strong",
                  q.excluded_reason && !active && "opacity-60",
                )}
                title={q.excluded_reason || undefined}
              >
                <CarrierBadge carrier={q.carrier} />
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate text-[13px] font-medium">{q.service}</span>
                  <span className="block truncate text-[12px] text-muted">
                    {q.carrier_name}
                    {q.transit_days ? ` · ${q.transit_days} business day${q.transit_days === 1 ? "" : "s"}` : ""}
                  </span>
                  {q.excluded_reason && <span className="block truncate text-[11.5px] text-muted">Set aside: {q.excluded_reason.toLowerCase()}</span>}
                </span>
                {q.on_time_probability != null && (
                  <span
                    className={clsx("num shrink-0 text-[11.5px] font-medium", q.on_time_probability >= 0.8 ? "text-ok" : q.on_time_probability >= 0.6 ? "text-warn" : "text-bad")}
                    title={q.expected_cost != null ? `Expected cost with lateness: ${money(q.expected_cost, q.currency)}` : "From this carrier's on-time record on similar shipments"}
                  >
                    {Math.round(q.on_time_probability * 100)}% on time
                  </span>
                )}
                {q.best_value && <Pill tone="brand">Best value</Pill>}
                {q.recommended && <Pill tone="ok">Recommended</Pill>}
                {q.test_carrier && <Pill tone="neutral">Test</Pill>}
                <span className="num text-[14px] font-semibold">{money(q.amount, q.currency)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {customsMissing && <CustomsNeeded />}
      {rates.quotes.length === 0 && <p className="text-[13px] text-muted">No carrier returned a price.</p>}
      {rates.failures.length > 0 && (
        <ul className="mt-3 space-y-1 text-[12px] text-muted">
          {rates.failures.map((f) => (
            <li key={f.carrier_name}>
              <span className="font-medium text-ink-2">{f.carrier_name}</span>: {f.reason}
            </li>
          ))}
        </ul>
      )}
      {rates.credit &&
        (rates.credit.enough ? (
          <p className="mt-3 flex items-center gap-1.5 text-[12px] text-muted">
            <Wallet size={13} className="shrink-0" />
            Lanewise fee {money(rates.credit.fee, rates.credit.currency)} from credit · {money(rates.credit.balance, rates.credit.currency)} left
          </p>
        ) : (
          <p className="mt-3 flex gap-2 rounded-xl bg-warn-bg px-3.5 py-2.5 text-[12.5px] text-warn">
            <Wallet size={16} className="mt-0.5 shrink-0" />
            <span>
              Not enough Lanewise credit for the {money(rates.credit.fee, rates.credit.currency)} label fee ({money(rates.credit.balance, rates.credit.currency)}{" "}
              left).{" "}
              <Link href="/settings/billing" className="font-medium underline">
                Add credit in Billing
              </Link>
            </span>
          </p>
        ))}
      <div className="mt-4 flex gap-2">
        <Button onClick={() => setRates(null)} disabled={pending}>
          Cancel
        </Button>
        <Button variant="primary" className="flex-1" onClick={buy} disabled={!picked || pending || customsMissing}>
          <Check size={16} /> {pending ? "Buying…" : picked ? `Buy label · ${money(picked.amount, picked.currency)}` : "Buy label"}
        </Button>
      </div>
    </div>
  );
}

function CustomsNeeded() {
  return (
    <a
      href="#customs"
      className="mt-3 flex gap-2 rounded-xl bg-warn-bg px-3.5 py-2.5 text-[12.5px] text-warn hover:underline"
    >
      <FileText size={16} className="mt-0.5 shrink-0" />
      This shipment crosses a border. Add the customs declaration before buying a label.
    </a>
  );
}

export function LabelPanel({
  shipment,
  canBuy,
  customs,
}: {
  shipment: Shipment;
  canBuy: boolean;
  customs?: { required: boolean; declared: boolean };
}) {
  const tz = useTimeZone();
  const [pending, start] = useTransition();
  const active = !!shipment.label_created_at && !shipment.label_voided_at;
  const trackingLink = shipment.carrier && shipment.tracking_number ? carrierTrackingLink(shipment.carrier, shipment.tracking_number) : null;
  const voidable = active && ["draft", "booked", "assigned"].includes(shipment.status);
  const isZpl = shipment.label_format === "ZPL";
  const href = `/api/labels/${shipment.id}`;

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) =>
    start(async () => {
      const r = await fn();
      toast(r.ok ? done : "Couldn't do that", r.ok ? undefined : r.error);
    });

  return (
    <section className="rounded-3xl bg-panel p-5">
      <div className="mb-4 flex items-center justify-between">
        <p className="text-[15px] font-medium">Shipping label</p>
        {active ? (
          <Pill tone="ok" icon={<Check size={13} />}>
            Active
          </Pill>
        ) : shipment.label_voided_at ? (
          <Pill tone="neutral" icon={<Ban size={13} />}>
            Voided
          </Pill>
        ) : null}
      </div>

      {active ? (
        <div>
          <div className="flex items-center gap-3 rounded-2xl bg-white p-4 shadow-card">
            <CarrierBadge carrier={shipment.carrier} />
            <div className="min-w-0 flex-1 leading-tight">
              <p className="truncate text-[14px] font-medium">{shipment.service}</p>
              <button
                className="mt-0.5 inline-flex items-center gap-1.5 font-mono text-[12px] text-muted hover:text-brand"
                onClick={async () => {
                  await navigator.clipboard.writeText(shipment.tracking_number);
                  toast("Tracking number copied");
                }}
                title="Copy tracking number"
              >
                {shipment.tracking_number} <Copy size={12} />
              </button>
            </div>
            {shipment.rate_amount != null && (
              <span className="num text-[15px] font-semibold">{money(shipment.rate_amount, shipment.rate_currency)}</span>
            )}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            {!isZpl && (
              <a href={href} target="_blank" rel="noopener" className="inline-flex h-10 items-center justify-center gap-2 rounded-full bg-ink text-[12.5px] font-medium text-white hover:bg-ink-2">
                <Printer size={15} /> Print 4×6 PDF
              </a>
            )}
            <a
              href={`${href}?download=1`}
              className={clsx(
                "inline-flex h-10 items-center justify-center gap-2 rounded-full border border-line-strong bg-white text-[12.5px] font-medium hover:bg-panel",
                isZpl && "col-span-2",
              )}
            >
              <Download size={15} /> Download {shipment.label_format}
            </a>
          </div>
          {customs?.required && customs.declared && (
            <a
              href={`/api/invoices/${shipment.id}`}
              target="_blank"
              rel="noopener"
              className="mt-2 inline-flex h-10 w-full items-center justify-center gap-2 rounded-full border border-line-strong bg-white text-[12.5px] font-medium hover:bg-panel"
            >
              <FileText size={15} /> Commercial invoice (print 3 copies)
            </a>
          )}
          <p className="mt-3 text-[12px] text-muted">
            Created {fmtTime(shipment.label_created_at, tz)} ·{" "}
            {shipment.tracking_checked_at ? `tracking checked ${fmtTime(shipment.tracking_checked_at, tz)}` : "tracking not checked yet"}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" disabled={pending} onClick={() => run(() => refreshTrackingAction(shipment.id), "Tracking updated")}>
              <RefreshCw size={14} /> Refresh tracking
            </Button>
            {trackingLink && (
              <a
                className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12px] text-muted hover:text-ink"
                href={trackingLink.href}
                target="_blank"
                rel="noopener noreferrer"
              >
                {trackingLink.label} <ExternalLink size={13} />
              </a>
            )}
            {voidable && canBuy && (
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto text-bad hover:bg-bad-bg"
                disabled={pending}
                onClick={() => {
                  if (confirm(`Void label ${shipment.tracking_number}? The carrier won't charge for a voided label.`)) {
                    run(() => voidLabelAction(shipment.id), "Label voided");
                  }
                }}
              >
                <Ban size={14} /> Void label
              </Button>
            )}
          </div>
        </div>
      ) : (
        <RatesPicker shipmentId={shipment.id} canBuy={canBuy} customsMissing={!!customs?.required && !customs.declared} />
      )}
      {!active && (
        <p className="mt-4 text-[12px] text-muted">
          Connect your own carrier accounts in{" "}
          <Link href="/settings/carriers" className="font-medium text-brand hover:underline">
            Settings → Carriers
          </Link>
          .
        </p>
      )}
    </section>
  );
}
