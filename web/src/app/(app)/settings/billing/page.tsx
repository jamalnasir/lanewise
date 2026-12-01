import { Bot, Box, Info, Mail, Tag, Truck, Users } from "lucide-react";

import { ApiErrorState } from "@/components/ApiErrorState";
import { api, getMe, type Billing, type Me } from "@/lib/api";
import { fmtDateWith, fmtInt } from "@/lib/format";
import { isAdmin } from "@/lib/roles";

import { BillingDetailsForm } from "./BillingDetailsForm";

export const metadata = { title: "Billing" };

const ICONS: Record<string, React.ReactNode> = {
  vehicles: <Truck size={17} />,
  seats: <Users size={17} />,
  shipments: <Box size={17} />,
  labels: <Tag size={17} />,
  ai: <Bot size={17} />,
  emails: <Mail size={17} />,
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
  const period = `${fmtDateWith(b.period_start, "UTC", { month: "short", day: "numeric" })} to ${fmtDateWith(
    new Date(new Date(b.period_end).getTime() - 86400000).toISOString(),
    "UTC",
    { month: "short", day: "numeric" },
  )}`;

  return (
    <>
      <div className="mb-5">
        <h2 className="text-[18px] font-medium tracking-[-0.01em]">Billing</h2>
        <p className="text-[13px] text-muted">Plan, usage and billing details for {me.organization.name}.</p>
      </div>

      <p className="mb-5 flex gap-2.5 rounded-2xl bg-info-bg px-5 py-3.5 text-[13px] text-brand">
        <Info size={17} className="mt-0.5 shrink-0" />
        {b.plan_note}
      </p>

      <div className="grid grid-cols-[minmax(0,1fr)_380px] gap-5">
        <div className="min-w-0 space-y-5">
          <section className="rounded-3xl bg-panel p-6">
            <p className="text-[15px] font-medium">Usage this month</p>
            <p className="mb-4 text-[12px] text-muted">{period} · counted from your own data</p>
            <div className="grid grid-cols-3 gap-3">
              {b.usage.map((u) => (
                <div key={u.key} className="rounded-2xl bg-white p-4">
                  <p className="flex items-center gap-2 text-[12.5px] text-muted">
                    <span className="text-brand">{ICONS[u.key]}</span>
                    {u.label}
                  </p>
                  <p className="num mt-1 text-[24px] tracking-[-0.02em] font-light">{fmtInt(u.used)}</p>
                  <p className="text-[12px] text-muted">{u.note}</p>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-3xl bg-panel p-6">
            <p className="mb-4 text-[15px] font-medium">Usage history</p>
            <div className="overflow-hidden rounded-2xl bg-white">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="eyebrow border-b border-line">
                    <th className="py-3 pl-4 font-medium">Month</th>
                    <th className="py-3 font-medium">Shipments</th>
                    <th className="py-3 text-right font-medium">Labels</th>
                    <th className="py-3 text-right font-medium">AI actions</th>
                    <th className="py-3 pr-4 text-right font-medium">Customer emails</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.month} className="border-b border-line last:border-0">
                      <td className="py-3 pl-4">{fmtDateWith(`${h.month}-15T12:00:00Z`, "UTC", { month: "long", year: "numeric" })}</td>
                      <td className="py-3">
                        <span className="flex items-center gap-3">
                          <span className="h-1.5 w-28 rounded-full bg-panel-2">
                            <span className="block h-full rounded-full bg-ink" style={{ width: `${(h.shipments / peak) * 100}%` }} />
                          </span>
                          <span className="num">{fmtInt(h.shipments)}</span>
                        </span>
                      </td>
                      <td className="num py-3 text-right">{fmtInt(h.labels)}</td>
                      <td className="num py-3 text-right">{fmtInt(h.ai_suggestions)}</td>
                      <td className="num py-3 pr-4 text-right">{fmtInt(h.customer_emails)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-3xl bg-panel p-6">
            <p className="text-[15px] font-medium">Invoices</p>
            <p className="mt-3 rounded-2xl bg-white p-5 text-center text-[13px] text-muted">No invoices yet. They appear here once billing is connected.</p>
          </section>
        </div>

        <section className="self-start rounded-3xl bg-panel p-6">
          <p className="text-[15px] font-medium">Billing details</p>
          <p className="mb-4 text-[12px] text-muted">Printed on invoices once billing is connected.</p>
          <BillingDetailsForm details={b.details} canEdit />
        </section>
      </div>
    </>
  );
}
