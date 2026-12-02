import { Bot, Box, CalendarDays, Info, Mail, Tag, Truck, Users } from "lucide-react";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DefRow, SettingsCard, SettingsHeader, tableFrame, theadRow } from "@/components/settings/ui";
import { Pill } from "@/components/ui";
import { api, getMe, type Billing, type Me } from "@/lib/api";
import { fmtDateWith, fmtInt } from "@/lib/format";
import { isAdmin } from "@/lib/roles";

import { BillingDetailsForm } from "./BillingDetailsForm";

export const metadata = { title: "Billing" };

const ICONS: Record<string, React.ReactNode> = {
  vehicles: <Truck size={15} />,
  seats: <Users size={15} />,
  shipments: <Box size={15} />,
  labels: <Tag size={15} />,
  ai: <Bot size={15} />,
  emails: <Mail size={15} />,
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
  try {
    b = await api.billing();
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  const history = b.history as unknown as Month[];
  const peak = Math.max(1, ...history.map((h) => h.shipments));
  const lastDay = new Date(new Date(b.period_end).getTime() - 86400000).toISOString();
  const period = `${fmtDateWith(b.period_start, "UTC", { month: "short", day: "numeric" })} to ${fmtDateWith(lastDay, "UTC", { month: "short", day: "numeric" })}`;

  return (
    <>
      <SettingsHeader
        title="Billing"
        subtitle={`Plan, usage and invoices for ${me.organization.name}.`}
        badges={
          <>
            <Pill tone="neutral" icon={<CalendarDays size={13} />}>
              Cycle {period}
            </Pill>
            <Pill tone="brand" icon={<Info size={13} />}>
              Billing not connected
            </Pill>
          </>
        }
      />

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,2.15fr)]">
        <section className="flex min-w-0 flex-col gap-3 rounded-3xl bg-ink p-5 text-white">
          <p className="text-[11px] leading-[14px] font-medium tracking-[0.055em] text-white/60 uppercase">Current plan</p>
          <div>
            <p className="text-[18px] font-medium tracking-[-0.01em]">No plan yet</p>
            <p className="mt-1 text-[13px] leading-snug text-white/70">{b.plan_note}</p>
          </div>
          <ul className="space-y-2 text-[13px] text-white/90">
            {b.usage
              .filter((u) => u.key === "vehicles" || u.key === "seats")
              .map((u) => (
                <li key={u.key} className="flex items-center gap-2">
                  <span className="text-lime">{ICONS[u.key]}</span>
                  {fmtInt(u.used)} {u.label.toLowerCase()} in use today
                </li>
              ))}
          </ul>
          <p className="mt-auto border-t border-white/15 pt-3 text-[12px] text-white/60">Usage is counted from your own data, so it&apos;s ready when billing is.</p>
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
          <SettingsCard title="Invoices">
            <div className={tableFrame}>
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className={theadRow}>
                    <th className="pl-4 font-medium">Invoice</th>
                    <th className="font-medium">Date</th>
                    <th className="font-medium">Amount</th>
                    <th className="pr-4 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-muted">
                      No invoices yet. They appear here once billing is connected.
                    </td>
                  </tr>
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

        <SettingsCard title="Payment and billing details" subtitle="Printed on invoices once billing is connected">
          <div>
            <DefRow label="Payment method">
              <span className="text-muted">Not connected</span>
            </DefRow>
            <BillingDetailsForm details={b.details} canEdit />
          </div>
        </SettingsCard>
      </div>
    </>
  );
}
