import clsx from "clsx";
import { Download, Plus } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { SearchBox, Topbar } from "@/components/shell/Topbar";
import { AgentOrb, Avatar, ButtonLink, CompanyMark, Eyebrow, Pill, type Tone } from "@/components/ui";
import { api, type Customer } from "@/lib/api";
import { customerInsights, threads } from "@/lib/demo";
import { fmtInt, fmtPct } from "@/lib/format";

export const metadata = { title: "Customers" };

const tierLabel: Record<string, string> = { enterprise: "Enterprise", mid_market: "Mid-market", smb: "SMB" };
const statusTone: Record<string, Tone> = { active: "ok", growing: "brand", at_risk: "warn", onboarding: "brand", churned: "neutral" };
const statusLabel: Record<string, string> = { active: "Active", growing: "Growing", at_risk: "At risk", onboarding: "Onboarding", churned: "Churned" };

function Stat({ label, value, note, chip }: { label: string; value: string; note: string; chip?: React.ReactNode }) {
  return (
    <div className="flex-1 border-l border-line pl-6 first:border-l-0 first:pl-0">
      <Eyebrow>{label}</Eyebrow>
      <div className="mt-2 flex items-center gap-2.5">
        <span className="num text-[38px] leading-none tracking-[-0.03em]">{value}</span>
        {chip}
      </div>
      <p className="mt-2.5 text-[13.5px] text-muted">{note}</p>
    </div>
  );
}

export default async function CustomersPage() {
  let customers: Customer[];
  let total: number;
  try {
    const page = await api.customers(100);
    customers = page.items;
    total = page.total;
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="CRM / Customers" title="Customers" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const active = customers.reduce((n, c) => n + c.stats.active_shipments, 0);
  const completed = customers.reduce((n, c) => n + c.stats.completed_shipments, 0);
  const onTimeWeighted = completed
    ? customers.reduce((n, c) => n + (c.stats.on_time_rate ?? 0) * c.stats.completed_shipments, 0) / completed
    : null;
  const atRisk = customers.filter((c) => c.status === "at_risk");
  const lastTouch = (name: string) => threads.find((t) => t.company === name);

  return (
    <>
      <Topbar
        breadcrumb="CRM / Customers"
        title="Customers"
        actions={
          <>
            <SearchBox />
            <button className="flex h-11 items-center gap-2 rounded-full border border-line-strong px-5 text-[14.5px] font-medium hover:bg-panel">
              <Download size={17} /> Import
            </button>
            <ButtonLink href="/customers" variant="primary">
              <Plus size={18} /> New customer
            </ButtonLink>
          </>
        }
      />

      <div className="mb-8 flex gap-6">
        <Stat label="Accounts" value={fmtInt(total)} note="All tiers" />
        <Stat label="Active shipments" value={fmtInt(active)} note="Across all accounts" />
        <Stat label="On-time, all accounts" value={fmtPct(onTimeWeighted)} note={`${fmtInt(completed)} delivered`} />
        <Stat label="Open conversations" value={fmtInt(threads.length)} note="Avg reply 4 min" chip={<Pill tone="neutral">{threads.filter((t) => t.aiDraft).length} by AI</Pill>} />
        <Stat
          label="Accounts at risk"
          value={fmtInt(atRisk.length)}
          note={atRisk.map((c) => c.name.split(" ")[0]).join(", ") || "None"}
          chip={<Pill tone="brandSolid">AI flagged</Pill>}
        />
      </div>

      <div className="mb-8 grid grid-cols-3 gap-5">
        {customerInsights.map((i) => (
          <article key={i.company} className="rounded-3xl bg-panel p-6">
            <div className="flex items-center gap-2.5">
              <AgentOrb />
              <span className="text-[12px] font-semibold uppercase tracking-[0.08em] text-muted">Customer agent</span>
              <span className={clsx("text-[12px] font-semibold uppercase tracking-[0.08em]", i.tone === "warn" ? "text-warn" : i.tone === "ok" ? "text-ok" : "text-brand")}>
                {i.kind}
              </span>
            </div>
            <div className="mt-4 flex gap-3">
              <CompanyMark name={i.company} size={34} />
              <div>
                <p className="text-[16px] font-medium">{i.company}</p>
                <p className="mt-1 text-[14px] leading-snug text-muted">{i.text}</p>
              </div>
            </div>
            <p className="mt-4 text-[14px] font-medium">{i.cta} →</p>
          </article>
        ))}
      </div>

      <div className="overflow-hidden rounded-3xl bg-panel p-1.5">
        <table className="w-full border-separate border-spacing-0 text-left">
          <thead>
            <tr className="eyebrow">
              <th className="py-4 pl-5 font-medium">Company</th>
              <th className="py-4 font-medium">Primary contact</th>
              <th className="py-4 text-right font-medium">Active</th>
              <th className="py-4 text-right font-medium">Completed</th>
              <th className="py-4 pl-8 font-medium">On-time</th>
              <th className="py-4 font-medium">Health</th>
              <th className="py-4 font-medium">Last interaction</th>
              <th className="py-4 pr-5 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="bg-white [&>tr:first-child>td:first-child]:rounded-tl-2xl [&>tr:first-child>td:last-child]:rounded-tr-2xl [&>tr:last-child>td:first-child]:rounded-bl-2xl [&>tr:last-child>td:last-child]:rounded-br-2xl">
            {customers.map((c) => {
              const primary = c.contacts.find((p) => p.is_primary) ?? c.contacts[0];
              const rate = c.stats.on_time_rate;
              const touch = lastTouch(c.name);
              const href = `/customers/${c.id}`;
              return (
                <tr key={c.id} className="group text-[14.5px] hover:bg-[#fafafb]">
                  <td className="border-b border-line py-4 pl-5">
                    <Link href={href} className="flex items-center gap-3">
                      <CompanyMark name={c.name} size={36} />
                      <span className="leading-tight">
                        <span className="block font-medium group-hover:text-brand">{c.name}</span>
                        <span className="text-[13px] text-muted">
                          {tierLabel[c.tier]} · {c.locations_summary}
                        </span>
                      </span>
                    </Link>
                  </td>
                  <td className="border-b border-line py-4">
                    {primary && (
                      <div className="flex items-center gap-3">
                        <Avatar name={primary.name} size={34} />
                        <div className="leading-tight">
                          <p className="font-medium">{primary.name}</p>
                          <p className="text-[13px] text-muted">{primary.title}</p>
                        </div>
                      </div>
                    )}
                  </td>
                  <td className="num border-b border-line py-4 text-right">{c.stats.active_shipments}</td>
                  <td className="num border-b border-line py-4 text-right">{c.stats.completed_shipments}</td>
                  <td className={clsx("num border-b border-line py-4 pl-8", rate !== null && rate !== undefined && rate < 0.95 && "text-warn")}>{fmtPct(rate)}</td>
                  <td className="border-b border-line py-4">
                    <span className="flex items-center gap-2.5">
                      <span className="num w-7">{c.health_score}</span>
                      <span className="h-1.5 w-20 rounded-full bg-panel-2">
                        <span
                          className={clsx("block h-full rounded-full", c.health_score >= 80 ? "bg-[#84cc16]" : c.health_score >= 70 ? "bg-[#f59e0b]" : "bg-bad")}
                          style={{ width: `${c.health_score}%` }}
                        />
                      </span>
                    </span>
                  </td>
                  <td className="border-b border-line py-4">
                    {touch ? (
                      <div className="leading-tight">
                        <p>{touch.at.includes("AM") || touch.at.includes("PM") ? "Today" : touch.at}</p>
                        <p className={clsx("text-[13px]", touch.aiDraft ? "text-brand" : "text-muted")}>
                          {touch.aiDraft ? "AI draft" : touch.channel} · {touch.at}
                        </p>
                      </div>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td className="border-b border-line py-4 pr-5">
                    <Pill tone={statusTone[c.status]}>{statusLabel[c.status]}</Pill>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-5 px-2 text-[14px] text-muted">
        Showing <span className="num font-medium text-ink">1–{customers.length}</span> of {total} accounts
      </p>
    </>
  );
}
