import { AlertTriangle, Bot, Box, CalendarDays, FlaskConical, Mail, ReceiptText, Tag, Truck, Users } from "lucide-react";
import { Suspense } from "react";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DefRow, SettingsCard, SettingsHeader, tableFrame, theadRow } from "@/components/settings/ui";
import { Pill } from "@/components/ui";
import { api, getMe, type Billing, type Me, type Wallet, type WalletEntry } from "@/lib/api";
import { fmtDateWith, fmtInt, fmtUsd as usd } from "@/lib/format";
import { isAdmin } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { BillingDetailsForm } from "./BillingDetailsForm";
import { AddCredit, CreditAlert, CreditReturn } from "./Credit";

export const metadata = { title: "Billing" };

const ICONS: Record<string, React.ReactNode> = {
  vehicles: <Truck size={15} />,
  seats: <Users size={15} />,
  shipments: <Box size={15} />,
  labels: <Tag size={15} />,
  ai: <Bot size={15} />,
  emails: <Mail size={15} />,
};

const KIND: Record<WalletEntry["kind"], string> = {
  credit: "Credit added",
  label_fee: "Label fee",
  label_refund: "Fee refunded",
  adjustment: "Adjustment",
};

type Month = { month: string; shipments: number; labels: number; ai_suggestions: number; customer_emails: number };

export default async function BillingPage() {
  let me: Me;
  try {
    me = await getMe();
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  if (!isAdmin(me.role)) {
    return <p className="rounded-3xl bg-panel p-8 text-center text-[13px] text-muted">Only owners and admins can see billing.</p>;
  }
  let b: Billing;
  let w: Wallet;
  try {
    [b, w] = await Promise.all([api.billing(), api.wallet()]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  const tz = await getTimeZone();
  const balance = Number(w.balance);
  const fee = Number(w.label_fee);
  const low = fee > 0 && balance < Number(w.low_balance_alert);
  const empty = fee > 0 && balance < fee;
  const history = b.history as unknown as Month[];
  const peak = Math.max(1, ...history.map((h) => h.shipments));
  const lastDay = new Date(new Date(b.period_end).getTime() - 86400000).toISOString();
  const period = `${fmtDateWith(b.period_start, "UTC", { month: "short", day: "numeric" })} to ${fmtDateWith(lastDay, "UTC", { month: "short", day: "numeric" })}`;

  return (
    <>
      <SettingsHeader
        title="Billing"
        subtitle={`Lanewise credit, usage and billing details for ${me.organization.name.replace(/\.$/, "")}.`}
        badges={
          <>
            <Pill tone="neutral" icon={<CalendarDays size={13} />}>
              Cycle {period}
            </Pill>
            {w.test_mode && (
              <Pill tone="warn" icon={<FlaskConical size={13} />}>
                Stripe test mode
              </Pill>
            )}
          </>
        }
      />

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,2.15fr)]">
        <section className="flex min-w-0 flex-col gap-4 rounded-3xl bg-ink p-5 text-white">
          <Suspense>
            <CreditReturn />
          </Suspense>
          <div className="flex items-start justify-between gap-3">
            <p className="text-[11px] leading-[14px] font-medium tracking-[0.055em] text-white/60 uppercase">Lanewise credit</p>
            {low && (
              <span className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${empty ? "bg-bad text-white" : "bg-lime text-lime-ink"}`}>
                <AlertTriangle size={12} /> {empty ? "Labels paused" : "Running low"}
              </span>
            )}
          </div>
          <div>
            <p className="num text-[34px] leading-none font-light tracking-[-0.02em]">{usd(balance)}</p>
            <p className="mt-2 text-[13px] leading-snug text-white/70">
              {fee > 0
                ? empty
                  ? `Not enough for the next label (${usd(fee)} each). Add credit to keep buying labels.`
                  : `Covers about ${(w.labels_left ?? 0).toLocaleString("en-US")} labels at ${usd(fee)} each.`
                : "Label fees are off, so labels don't use credit."}
            </p>
          </div>
          <AddCredit wallet={w} className="self-start" />
          {!w.can_add_credit && <p className="text-[12px] text-white/60">Adding credit needs the Stripe keys set on the server.</p>}
          <dl className="mt-auto grid grid-cols-3 gap-3 border-t border-white/15 pt-3 text-[12px]">
            <div>
              <dt className="text-white/55">Labels this month</dt>
              <dd className="num mt-0.5 text-[15px]">{fmtInt(w.month_labels)}</dd>
            </div>
            <div>
              <dt className="text-white/55">Fees this month</dt>
              <dd className="num mt-0.5 text-[15px]">{usd(w.month_fees)}</dd>
            </div>
            <div>
              <dt className="text-white/55">Added this month</dt>
              <dd className="num mt-0.5 text-[15px]">{usd(w.month_credit)}</dd>
            </div>
          </dl>
          <p className="text-[11.5px] leading-snug text-white/55">Postage is billed by each carrier to your own carrier account, not from this credit.</p>
        </section>

        <SettingsCard title="Usage this cycle" subtitle={`${period} · counted from your own data`}>
          <div className="grid gap-x-8 sm:grid-cols-2">
            {b.usage.map((u) => (
              <DefRow
                key={u.key}
                label={
                  <span className="flex items-center gap-2 text-ink">
                    <span className="text-brand">{ICONS[u.key]}</span>
                    {u.label}
                  </span>
                }
              >
                <span className="leading-tight">
                  <span className="num block text-[15px] font-light">{fmtInt(u.used)}</span>
                  <span className="block text-[11.5px] text-muted">{u.note}</span>
                </span>
              </DefRow>
            ))}
          </div>
        </SettingsCard>
      </div>

      <div className="mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0 space-y-5">
          <SettingsCard title="Credit activity" subtitle="Every top-up, label fee and refund, newest first">
            <div className={tableFrame}>
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className={theadRow}>
                    <th className="pl-4 font-medium">Date</th>
                    <th className="font-medium">Activity</th>
                    <th className="text-right font-medium">Amount</th>
                    <th className="text-right font-medium">Balance</th>
                    <th className="pr-4 text-right font-medium">Receipt</th>
                  </tr>
                </thead>
                <tbody>
                  {w.entries.map((e) => {
                    const amount = Number(e.amount);
                    return (
                      <tr key={e.id} className="h-12 border-b border-line last:border-0">
                        <td className="pr-3 pl-4 whitespace-nowrap text-muted">
                          {fmtDateWith(e.created_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                        </td>
                        <td className="w-full max-w-0">
                          <span className="block truncate font-medium">{KIND[e.kind]}</span>
                          <span className="block truncate text-[12px] text-muted">
                            {e.description}
                            {e.created_by_name && ` · ${e.created_by_name}`}
                          </span>
                        </td>
                        <td className={`num pl-3 text-right whitespace-nowrap ${amount > 0 ? "text-ok" : ""}`}>
                          {amount > 0 ? "+" : "−"}
                          {usd(Math.abs(amount))}
                        </td>
                        <td className="num pl-3 text-right whitespace-nowrap text-muted">{usd(e.balance_after)}</td>
                        <td className="pr-4 pl-3 text-right">
                          {e.receipt_url ? (
                            <a href={e.receipt_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[12.5px] font-medium text-brand hover:underline">
                              <ReceiptText size={14} /> View
                            </a>
                          ) : (
                            <span className="text-faint">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {w.entries.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-muted">
                        No credit activity yet. Top-ups, label fees and refunds will show here.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </SettingsCard>

          <SettingsCard title="Usage history" subtitle="Month by month, from your own data">
            <div className={tableFrame}>
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className={theadRow}>
                    <th className="pl-4 font-medium">Month</th>
                    <th className="font-medium">Shipments</th>
                    <th className="text-right font-medium">Labels</th>
                    <th className="text-right font-medium">AI actions</th>
                    <th className="pr-4 text-right font-medium">Customer emails</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.month} className="h-11 border-b border-line last:border-0">
                      <td className="pl-4">{fmtDateWith(`${h.month}-15T12:00:00Z`, "UTC", { month: "long", year: "numeric" })}</td>
                      <td>
                        <span className="flex items-center gap-3">
                          <span className="h-1.5 w-28 rounded-full bg-panel-2">
                            <span className="block h-full rounded-full bg-ink" style={{ width: `${(h.shipments / peak) * 100}%` }} />
                          </span>
                          <span className="num">{fmtInt(h.shipments)}</span>
                        </span>
                      </td>
                      <td className="num text-right">{fmtInt(h.labels)}</td>
                      <td className="num text-right">{fmtInt(h.ai_suggestions)}</td>
                      <td className="num pr-4 text-right">{fmtInt(h.customer_emails)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SettingsCard>
        </div>

        <SettingsCard title="Payment and billing details" subtitle="For your records and future Lanewise invoices">
          <div>
            <DefRow label="Payment method">
              <span className="text-muted">Card, entered on Stripe&apos;s page each time you add credit</span>
            </DefRow>
            {fee > 0 && (
              <DefRow label="Low-credit alert">
                <CreditAlert value={w.low_balance_alert} />
              </DefRow>
            )}
            <BillingDetailsForm details={b.details} canEdit />
          </div>
        </SettingsCard>
      </div>
    </>
  );
}
