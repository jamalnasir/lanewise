import clsx from "clsx";
import { Calendar, CheckCircle2, FileText, Mail, MessageSquareText, Plus, Send } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ApiErrorState } from "@/components/ApiErrorState";
import { OnTimeChart } from "@/components/OnTimeChart";
import { Topbar } from "@/components/shell/Topbar";
import { AgentLabel, Avatar, Button, ButtonLink, CompanyMark, Eyebrow, Panel, Pill, StatusPill, TabLink } from "@/components/ui";
import { api, ApiError, type Customer, type Shipment } from "@/lib/api";
import { accountBriefs, onTimeSeries, threads } from "@/lib/demo";
import { daysAgo, fmtDateWith, fmtPct, fmtTime } from "@/lib/format";
import { getTimeZone } from "@/lib/timezone";

const tierLabel: Record<string, string> = { enterprise: "Enterprise", mid_market: "Mid-market", smb: "SMB" };

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-line py-3.5 text-[14.5px] last:border-b-0">
      <span className="text-muted">{k}</span>
      <span className="text-right font-medium">{v}</span>
    </div>
  );
}

function Tile({ label, value, note, noteTone }: { label: string; value: string; note: string; noteTone?: "ok" | "muted" }) {
  return (
    <div className="rounded-3xl bg-panel p-5">
      <Eyebrow>{label}</Eyebrow>
      <p className="num mt-2 text-[34px] leading-none tracking-[-0.03em]">{value}</p>
      <p className={clsx("mt-3 text-[13.5px]", noteTone === "ok" ? "text-ok" : "text-muted")}>{note}</p>
    </div>
  );
}

function lanes(shipments: Shipment[]) {
  const counts = new Map<string, number>();
  for (const s of shipments) {
    const k = `${s.origin_city} → ${s.destination_city}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
}

export default async function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const tz = await getTimeZone();
  const { id } = await params;
  let c: Customer;
  let shipments: Shipment[];
  try {
    [c, { items: shipments }] = await Promise.all([api.customer(id), api.shipments({ customer_id: id, limit: 200 })]);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 422)) notFound();
    return (
      <>
        <Topbar breadcrumb="Customers" title="Customer" back="/customers" />
        <ApiErrorState error={e} />
      </>
    );
  }

  const brief = accountBriefs[c.id] ?? accountBriefs.default!;
  const active = shipments.filter((s) => !["delivered", "cancelled", "draft"].includes(s.status));
  const topLanes = lanes(shipments);
  const maxLane = topLanes[0]?.[1] ?? 1;
  const primary = c.contacts.find((p) => p.is_primary) ?? c.contacts[0];
  const convo = threads.filter((t) => t.company === c.name).concat(threads.filter((t) => t.company !== c.name)).slice(0, 2);
  const chartStart = daysAgo(29);
  const healthy = c.health_score >= 80 ? "Healthy" : c.health_score >= 70 ? "Watch" : "At risk";

  return (
    <>
      <Topbar
        back="/customers"
        leading={
          <span className="flex h-[76px] w-[76px] shrink-0 items-center justify-center">
            <CompanyMark name={c.name} size={76} />
          </span>
        }
        breadcrumb={`Customers / ${c.name} · ${tierLabel[c.tier]}`}
        title={c.name}
        titleAddon={
          <Pill tone={c.status === "at_risk" ? "warn" : "ok"} icon={<CheckCircle2 size={15} />}>
            {c.status === "at_risk" ? "At-risk account" : "Active account"}
          </Pill>
        }
        actions={
          <>
            <ButtonLink href="/inbox">
              <MessageSquareText size={17} /> Message
            </ButtonLink>
            <Button>
              <FileText size={17} /> Account brief
            </Button>
            <ButtonLink href="/shipments/new" variant="primary">
              <Plus size={18} /> Book shipment
            </ButtonLink>
          </>
        }
      />

      <div className="grid grid-cols-[400px_1fr] gap-6">
        <Panel className="self-start p-6">
          <Eyebrow>Account health</Eyebrow>
          <p className="mt-2 flex items-baseline gap-2">
            <span className="num text-[72px] leading-none tracking-[-0.05em]">{c.health_score}</span>
            <span className="text-[15px] text-muted">/ 100 · {healthy}</span>
          </p>
          <div className="mt-4 grid grid-cols-5 gap-1.5">
            {[0, 1, 2, 3, 4].map((i) => (
              <span key={i} className={clsx("h-1.5 rounded-full", i < Math.round(c.health_score / 20) ? "bg-[#84cc16]" : "bg-line-strong")} />
            ))}
          </div>
          <div className="mt-5">
            <Row
              k="Account owner"
              v={
                <span className="flex items-center gap-2">
                  <Avatar name={c.account_owner || "—"} size={26} /> {c.account_owner || "—"}
                </span>
              }
            />
            <Row k="Customer since" v={c.customer_since ? /* a calendar date, not a moment: format it as given */ fmtDateWith(c.customer_since, "UTC", { month: "short", year: "numeric" }) : "—"} />
            <Row k="Payment terms" v={c.payment_terms} />
            <Row k="Locations" v={c.locations_summary || "—"} />
            <Row k="Prefers" v={c.contact_preference || "—"} />
          </div>

          <Eyebrow className="mt-6">Contacts</Eyebrow>
          <ul className="mt-2">
            {c.contacts.map((p) => (
              <li key={p.id} className="flex items-center gap-3 py-2.5">
                <Avatar name={p.name} size={40} />
                <div className="flex-1 leading-tight">
                  <p className="font-medium">{p.name}</p>
                  <p className="text-[13px] text-muted">{p.title}</p>
                </div>
                {p.is_primary ? <Pill tone="neutral" className="bg-white">Primary</Pill> : <Mail size={18} className="text-ink-2" />}
              </li>
            ))}
          </ul>

          <Eyebrow className="mt-6">Top lanes · all time</Eyebrow>
          <ul className="mt-3 space-y-4">
            {topLanes.map(([lane, n]) => (
              <li key={lane}>
                <div className="flex justify-between text-[14.5px]">
                  <span className="font-medium">{lane}</span>
                  <span className="num text-muted">{n} loads</span>
                </div>
                <span className="mt-2 block h-1 rounded-full bg-line-strong">
                  <span className="block h-full rounded-full bg-ink" style={{ width: `${(n / maxLane) * 100}%` }} />
                </span>
              </li>
            ))}
            {topLanes.length === 0 && <li className="text-[14px] text-muted">No shipments yet.</li>}
          </ul>
        </Panel>

        <div className="min-w-0">
          <nav className="mb-6 flex gap-9 border-b border-line">
            <TabLink href={`/customers/${c.id}`} active>Overview</TabLink>
            <TabLink href="/shipments" count={shipments.length}>Shipments</TabLink>
            <TabLink href="/inbox" count={convo.length}>Communication</TabLink>
          </nav>

          <section className="ai-surface rounded-3xl p-7">
            <div className="flex items-center justify-between">
              <AgentLabel>Customer agent · account brief · updated {fmtTime(new Date().toISOString(), tz)}</AgentLabel>
              <span className="text-[12.5px] text-muted" title="Generated by the agents module once it ships">Sample brief</span>
            </div>
            <p className="mt-4 text-[25px] leading-[1.3] tracking-[-0.015em]">
              {c.name.split(" ")[0]}&apos;s {brief.brief.charAt(0).toLowerCase() + brief.brief.slice(1)}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Pill className="bg-white text-ink">{active.length} active shipments</Pill>
              {brief.chips.map((chip) => (
                <Pill key={chip.label} tone={chip.tone} className="bg-white">
                  {chip.label}
                </Pill>
              ))}
            </div>
            <div className="mt-4 flex items-center justify-between rounded-2xl bg-white px-5 py-4">
              <div>
                <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[#8a6a00]">Opportunity</p>
                <p className="mt-1 text-[15px]">{brief.opportunity}</p>
              </div>
              <span className="text-[14px] font-medium text-brand">View analysis →</span>
            </div>
            <div className="mt-4 flex items-center gap-3">
              <Button variant="dark" size="sm">
                <Send size={15} /> Send ETA update
              </Button>
              <Button size="sm" className="bg-white">Offer dock slots</Button>
              <span className="flex items-center gap-2 text-[14px] text-ink-2">
                <Calendar size={16} /> Schedule QBR
              </span>
            </div>
          </section>

          <div className="mt-5 grid grid-cols-[1fr_200px_200px] gap-5">
            <Panel className="row-span-2 p-6">
              <div className="flex items-start justify-between">
                <div>
                  <p className="text-[18px] font-medium">On-time delivery · 30 days</p>
                  <p className="text-[13.5px] text-muted">
                    30-day average {(onTimeSeries.reduce((a, b) => a + b, 0) / onTimeSeries.length).toFixed(1)}% · target 95%
                  </p>
                </div>
                <div className="flex rounded-full bg-white p-1 text-[13.5px]">
                  {["30d", "90d", "1y"].map((p, i) => (
                    <span key={p} className={clsx("rounded-full px-4 py-1.5", i === 0 ? "bg-panel font-medium" : "text-muted")}>{p}</span>
                  ))}
                </div>
              </div>
              <div className="mt-4">
                <OnTimeChart series={onTimeSeries} start={chartStart} />
              </div>
            </Panel>
            <Tile label="Active" value={String(active.length)} note={`${active.filter((s) => s.status === "out_for_delivery").length} out for delivery`} />
            <Tile label="Completed" value={String(c.stats.completed_shipments)} note="all time" />
            <Tile label="On-time" value={fmtPct(c.stats.on_time_rate)} note="delivered in window" noteTone="ok" />
            <Tile label="Health" value={String(c.health_score)} note={healthy} />
          </div>

          <div className="mt-5 grid grid-cols-[1fr_440px] gap-5">
            <Panel className="p-6">
              <div className="flex items-center justify-between">
                <p className="text-[18px] font-medium">Active shipments</p>
                <Link href="/shipments" className="text-[14px] font-medium text-brand">
                  All {active.length} →
                </Link>
              </div>
              <ul className="mt-2 divide-y divide-line">
                {active.slice(0, 4).map((s) => (
                  <li key={s.id} className="flex items-center gap-4 py-3.5">
                    <div className="flex-1 leading-tight">
                      <p className="font-mono text-[14px] font-medium">{s.number}</p>
                      <p className="text-[13.5px] text-muted">
                        {s.origin_city} → {s.destination_city}
                      </p>
                    </div>
                    <StatusPill {...s} />
                    <div className="w-24 text-right leading-tight">
                      <p className={clsx("num font-medium", s.risk_level !== "low" && "text-warn")}>{fmtTime(s.eta, tz)}</p>
                      <p className="text-[12px] text-muted">ETA</p>
                    </div>
                  </li>
                ))}
                {active.length === 0 && <li className="py-6 text-[14px] text-muted">No active shipments.</li>}
              </ul>
            </Panel>
            <Panel className="p-6">
              <div className="flex items-center justify-between">
                <p className="text-[18px] font-medium">Conversations</p>
                <Link href="/inbox" className="text-[14px] font-medium text-brand">
                  Open inbox →
                </Link>
              </div>
              <div className="mt-3 space-y-3">
                {convo.map((t) => (
                  <div key={t.id} className="flex gap-3 rounded-2xl bg-white p-4 shadow-card">
                    <Avatar name={t.name} size={38} />
                    <div className="min-w-0 flex-1">
                      <div className="flex justify-between">
                        <p className="font-medium">{t.name}</p>
                        <span className="num text-[13px] text-muted">{t.at}</span>
                      </div>
                      <p className="text-[13.5px] text-brand">
                        {t.channel} · {t.ref}
                      </p>
                      <p className="truncate text-[13.5px] text-ink-2">{t.preview}</p>
                    </div>
                  </div>
                ))}
              </div>
              {primary && <p className="mt-3 text-[13px] text-muted">Primary contact: {primary.name}</p>}
            </Panel>
          </div>
        </div>
      </div>
    </>
  );
}
