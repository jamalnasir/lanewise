import clsx from "clsx";
import { ArrowRight, Check, Download, FileText, Mail, MessageSquare, Pencil, Plus } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AccountBrief } from "@/components/customers/AccountBrief";
import { ApiErrorState } from "@/components/ApiErrorState";
import { TablePager } from "@/components/customers/TablePager";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, ButtonLink, CompanyMark, Pill, StatusPill } from "@/components/ui";
import {
  api,
  ApiError,
  getMe,
  type Conversation,
  type Customer,
  type CustomerOnTime,
  type DocumentsPage,
  type Shipment,
  type PortalUserT,
  type ShipmentPage,
  type AccountBrief as AccountBriefData,
} from "@/lib/api";
import {
  CUSTOMER_PAGE_SIZE,
  CUSTOMER_TABS,
  channelLabel,
  composeHref,
  contactRoleLabel,
  customerStatusLabel,
  customerStatusTone,
  tierLabel,
  type CustomerTab,
} from "@/lib/customers";
import { DOC_KINDS } from "@/lib/documents";
import { fmtDateWith, fmtInt, fmtMoney, fmtPct, fmtTime } from "@/lib/format";
import { listTime } from "@/lib/inbox";
import { can, type Access } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { ContractsManager, RenewBadge, SitesManager, TestReportButton } from "./Managers";
import { OnTimeLine } from "./OnTimeLine";
import { PortalAccess } from "./PortalAccess";

type Params = { tab?: string; range?: string; view?: string; page?: string };

const RANGES = [
  { days: 30, label: "30d" },
  { days: 90, label: "90d" },
  { days: 365, label: "1y" },
] as const;
const SHIPMENT_VIEWS = [
  { key: "all", label: "All" },
  { key: "in_transit", label: "In transit" },
  { key: "at_risk", label: "At risk" },
  { key: "delayed", label: "Delayed" },
  { key: "delivered", label: "Delivered" },
  { key: "exceptions", label: "Exceptions" },
] as const;

const chip = (on: boolean) =>
  clsx(
    "flex h-[30px] shrink-0 items-center gap-2 rounded-full px-3 text-[12px] font-medium whitespace-nowrap",
    on ? "bg-ink text-white" : "border border-line bg-white text-ink-2 hover:border-line-strong hover:text-ink",
  );
const chipCount = (on: boolean) => clsx("num rounded-full px-1 leading-4", on ? "bg-[#1e1e22] text-[#a1a1a8]" : "bg-panel-2 text-muted");

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-line py-3 last:border-b-0">
      <dt className="shrink-0 text-[12px] text-muted">{k}</dt>
      <dd className="min-w-0 truncate text-right text-[13px]">{v}</dd>
    </div>
  );
}

function Tile({ label, value, note, noteTone }: { label: string; value: string; note: string; noteTone?: "ok" | "warn" }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-[20px] bg-panel p-4">
      <p className="eyebrow">{label}</p>
      <p className="num mt-1 text-[24px] leading-7 font-semibold tracking-[-0.02em]">{value}</p>
      <p className={clsx("truncate text-[12px]", noteTone === "ok" ? "text-ok" : noteTone === "warn" ? "text-warn" : "text-muted")}>{note}</p>
    </div>
  );
}

function CardHeader({ title, link }: { title: string; link?: { href: string; label: string } }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-[15px] font-medium">{title}</h2>
      {link && (
        <Link href={link.href} className="inline-flex items-center gap-1 text-[12px] font-medium text-brand hover:underline">
          {link.label} <ArrowRight size={13} />
        </Link>
      )}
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

const money = (v: string | null | undefined) => (v ? `$${Number(v).toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "—");

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  try {
    return { title: (await api.customer((await params).id)).name };
  } catch {
    return { title: "Customer" };
  }
}

export default async function CustomerPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Params> }) {
  const tz = await getTimeZone();
  const { id } = await params;
  const sp = await searchParams;
  const tab: CustomerTab = CUSTOMER_TABS.some((t) => t.key === sp.tab) ? (sp.tab as CustomerTab) : "overview";
  const range = (RANGES.find((r) => String(r.days) === sp.range)?.days ?? 30) as 30 | 90 | 365;
  const view = SHIPMENT_VIEWS.some((v) => v.key === sp.view) ? sp.view! : "all";
  const page = Math.max(1, Number(sp.page) || 1);

  let c: Customer;
  let recent: ShipmentPage;
  let access: Access = {};
  let slug = "";
  let portalUsers: PortalUserT[] = [];
  try {
    const [customer, ships, me, portal] = await Promise.all([
      api.customer(id),
      api.shipments({ customer_id: id, limit: 200 }),
      getMe().catch(() => null),
      api.portalUsers(id).catch(() => [] as PortalUserT[]),
    ]);
    c = customer;
    recent = ships;
    access = me?.access ?? {};
    slug = me?.organization.slug ?? "";
    portalUsers = portal;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 422)) notFound();
    return (
      <>
        <Topbar breadcrumb="Customers" title="Customer" back="/customers" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const canEdit = can(access, "customers", "edit");
  const base = `/customers/${c.id}`;
  const tabHref = (t: CustomerTab, extra: Record<string, string | number> = {}) => {
    const qs = new URLSearchParams(Object.entries({ ...(t === "overview" ? {} : { tab: t }), ...extra }).map(([k, v]) => [k, String(v)]));
    return `${base}${qs.size ? `?${qs}` : ""}`;
  };

  // Tab data (only what the open tab needs) plus the counts every tab label shows.
  let onTime: CustomerOnTime | null = null;
  let brief: AccountBriefData | null = null;
  let shipmentsPage: ShipmentPage | null = null;
  let tabError: unknown = null;
  const [convRes, docsRes] = await Promise.allSettled([
    api.conversations({ customer_id: c.id, status: "all", limit: tab === "communication" ? 200 : 3 }),
    api.documents({ customer_id: c.id }),
  ]);
  const conversations: Conversation[] | null = convRes.status === "fulfilled" ? convRes.value.items : null;
  const conversationTotal = convRes.status === "fulfilled" ? convRes.value.total : undefined;
  const documents: DocumentsPage | null = docsRes.status === "fulfilled" ? docsRes.value : null;
  try {
    if (tab === "overview") [onTime, brief] = await Promise.all([api.customerOnTime(c.id, range), api.customerBrief(c.id).catch(() => null)]);
    if (tab === "shipments")
      shipmentsPage = await api.shipments({ customer_id: c.id, view, limit: CUSTOMER_PAGE_SIZE, offset: (page - 1) * CUSTOMER_PAGE_SIZE });
    if (tab === "documents" && docsRes.status === "rejected") throw docsRes.reason;
  } catch (e) {
    tabError = e;
  }

  const shipments = recent.items;
  const active = shipments.filter((s) => !["delivered", "cancelled", "draft", "failed"].includes(s.status));
  const topLanes = lanes(shipments);
  const maxLane = topLanes[0]?.[1] ?? 1;
  const primary = c.contacts.find((p) => p.is_primary) ?? c.contacts[0];
  const healthy = c.health_score >= 80 ? "Healthy" : c.health_score >= 70 ? "Watch" : "At risk";
  const uploadedDocs = (documents?.items ?? []).filter((d) => d.source === "upload").map((d) => ({ id: d.id, filename: d.filename }));
  const renewing = c.contracts.filter((k) => k.renews_in_days !== null && k.renews_in_days !== undefined);
  const counts: Partial<Record<CustomerTab, number | undefined>> = {
    shipments: recent.counts.all ?? recent.total,
    communication: conversationTotal,
    documents: documents?.items.length,
    contracts: c.contracts.length,
    addresses: c.locations.length,
  };

  return (
    <>
      <Topbar
        back="/customers"
        leading={
          <span className="mt-[14px] shrink-0">
            <CompanyMark name={c.name} size={48} />
          </span>
        }
        breadcrumb={`Customers / ${c.name} · ${tierLabel[c.tier]}`}
        title={c.name}
        titleAddon={
          <Pill tone={customerStatusTone[c.status]} className="!px-3 !py-0.5" icon={<span className="h-1.5 w-1.5 rounded-full bg-current" />}>
            {customerStatusLabel[c.status]} account
          </Pill>
        }
        actions={
          <>
            <ButtonLink href={composeHref(c.id, primary?.id)}>
              <MessageSquare size={17} /> Message
            </ButtonLink>
            {canEdit && (
              <ButtonLink href={`${base}/edit`}>
                <Pencil size={16} /> Edit
              </ButtonLink>
            )}
            <ButtonLink href={`/shipments/new?customer_id=${c.id}`} variant="primary">
              <Plus size={18} /> Book shipment
            </ButtonLink>
          </>
        }
      />

      <div className="grid grid-cols-[320px_minmax(0,1fr)] gap-5">
        <aside className="self-start rounded-3xl bg-panel p-5">
          <section>
            <h2 className="eyebrow">Account health</h2>
            <p className="mt-2 flex items-baseline gap-1.5">
              <span className="num text-[40px] leading-none font-semibold tracking-[-0.02em]">{c.health_score}</span>
              <span className="text-[13px] text-muted">/ 100 · {healthy}</span>
            </p>
            <div className="mt-3 grid grid-cols-5 gap-1">
              {[0, 1, 2, 3, 4].map((i) => (
                <span key={i} className={clsx("h-1.5 rounded-full", i < Math.round(c.health_score / 20) ? "bg-[#84cc16]" : "bg-line-strong")} />
              ))}
            </div>
          </section>
          <dl className="mt-4 border-t border-line">
            <Row
              k="NPS · 90 days"
              v={
                c.stats.nps != null ? (
                  <span title={`${c.stats.nps_responses} responses${c.stats.avg_rating != null ? ` · ${c.stats.avg_rating.toFixed(1)} / 5 stars` : ""}`}>
                    {c.stats.nps} · {c.stats.nps_responses} resp.
                  </span>
                ) : (
                  <span className="text-muted">No ratings yet</span>
                )
              }
            />
            {c.legal_name && <Row k="Legal name" v={c.legal_name} />}
            {c.industry && <Row k="Industry" v={c.industry} />}
            {c.website && (
              <Row
                k="Website"
                v={
                  <a href={/^https?:\/\//.test(c.website) ? c.website : `https://${c.website}`} target="_blank" rel="noreferrer" className="text-brand hover:underline">
                    {c.website.replace(/^https?:\/\//, "")}
                  </a>
                }
              />
            )}
            {c.headquarters && <Row k="Headquarters" v={<span title={c.headquarters}>{c.headquarters}</span>} />}
            <Row
              k="Account owner"
              v={
                <span className="inline-flex items-center gap-2">
                  <Avatar name={c.account_owner || "—"} size={20} /> {c.account_owner || "—"}
                </span>
              }
            />
            <Row k="Customer since" v={c.customer_since ? /* a calendar date, not a moment: format it as given */ fmtDateWith(c.customer_since, "UTC", { month: "short", year: "numeric" }) : "—"} />
            <Row k="Payment terms" v={c.payment_terms} />
            <Row k="Credit limit" v={money(c.credit_limit)} />
            <Row k="Locations" v={<span title={c.locations_summary}>{c.locations_summary || "—"}</span>} />
            <Row k="Prefers" v={c.contact_preference || "—"} />
          </dl>

          <h2 className="eyebrow mt-5">Contacts</h2>
          <ul className="mt-2 space-y-1">
            {c.contacts.map((p) => (
              <li key={p.id} className="flex items-center gap-2.5 py-1.5">
                <Avatar name={p.name} size={28} />
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="truncate text-[13px]">{p.name}</p>
                  <p className="mt-0.5 truncate text-[12px] text-muted">{[p.title, p.role !== "primary" ? contactRoleLabel[p.role] : null].filter(Boolean).join(" · ")}</p>
                </div>
                {p.is_primary && <span className="rounded-full bg-white px-2 py-0.5 text-[12px] font-medium text-ink-2">Primary</span>}
                <Link href={composeHref(c.id, p.id)} aria-label={`Message ${p.name}`} title={`Message ${p.name}`} className="rounded-lg p-1.5 text-ink-2 hover:bg-white hover:text-brand">
                  <Mail size={15} />
                </Link>
              </li>
            ))}
            {c.contacts.length === 0 && <li className="py-1 text-[12px] text-muted">No contacts yet.</li>}
          </ul>

          <PortalAccess customerId={c.id} slug={slug} users={portalUsers} canEdit={canEdit} />

          <h2 className="eyebrow mt-5">Top lanes · recent</h2>
          <ul className="mt-3 space-y-3">
            {topLanes.map(([lane, n]) => (
              <li key={lane}>
                <div className="flex justify-between gap-3 text-[12px]">
                  <span className="truncate text-[13px]">{lane}</span>
                  <span className="num shrink-0 text-muted">{n} loads</span>
                </div>
                <span className="mt-1.5 block h-1 rounded-full bg-line-strong">
                  <span className="block h-full rounded-full bg-ink" style={{ width: `${(n / maxLane) * 100}%` }} />
                </span>
              </li>
            ))}
            {topLanes.length === 0 && <li className="text-[12px] text-muted">No shipments yet.</li>}
          </ul>

          <h2 className="eyebrow mt-5">Contracts · {c.contracts.length}</h2>
          <ul className="mt-2 space-y-1.5">
            {c.contracts.map((k) => (
              <li key={k.id} className="flex items-center justify-between gap-3 text-[12px]">
                <Link href={tabHref("contracts")} className="truncate text-[13px] hover:text-brand">
                  {k.name}
                </Link>
                <RenewBadge days={k.renews_in_days} />
              </li>
            ))}
            {c.contracts.length === 0 && <li className="text-[12px] text-muted">No contracts on file.</li>}
          </ul>

          <h2 className="eyebrow mt-5">Weekly on-time report</h2>
          <p className="mt-2 text-[12px] text-muted">
            {c.weekly_report ? `On · Mondays after 8:00 AM to ${primary?.email || "the primary contact"}` : "Off. Turn it on in Edit."}
          </p>
          {canEdit && primary?.email && (
            <div className="mt-3">
              <TestReportButton customerId={c.id} />
            </div>
          )}
        </aside>

        <div className="flex min-w-0 flex-col gap-5">
          <nav className="flex gap-x-6 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_var(--color-line)]">
            {CUSTOMER_TABS.map((t) => {
              const on = tab === t.key;
              const n = counts[t.key];
              return (
                <Link
                  key={t.key}
                  href={tabHref(t.key)}
                  aria-current={on ? "page" : undefined}
                  className={clsx("relative flex items-center gap-1.5 pb-3 text-[13px] whitespace-nowrap", on ? "font-medium text-ink" : "text-muted hover:text-ink")}
                >
                  {t.label}
                  {n !== undefined && <span className={clsx("num rounded-full px-1.5 text-[11px] leading-4", on ? "bg-ink text-white" : "bg-panel-2 text-muted")}>{n}</span>}
                  {on && <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-ink" />}
                </Link>
              );
            })}
          </nav>

          {tabError ? <ApiErrorState error={tabError} /> : null}

          {tab === "overview" && (
            <>
              {renewing.length > 0 && (
                <div className="flex items-center gap-3 rounded-[20px] bg-warn-bg px-4 py-3 text-[13px] text-warn">
                  {renewing.map((k) => `${k.name} renews ${k.renews_in_days! < 0 ? `${-k.renews_in_days!} days ago` : `in ${k.renews_in_days} days`}`).join(" · ")}
                </div>
              )}

              {brief && (
                <AccountBrief
                  brief={brief}
                  canAct={canEdit}
                  laneHref={brief.top_lane ? `/shipments?${new URLSearchParams({ lane: brief.top_lane.replace(" → ", "|"), q: c.name })}` : null}
                />
              )}

              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,320px)] gap-5">
                {onTime ? (
                  <section className="rounded-3xl bg-panel p-5">
                    <div className="mb-3 flex items-start justify-between gap-3">
                      <div>
                        <h2 className="text-[15px] font-medium">
                          On-time delivery · {range === 365 ? "1 year" : `${range} days`}
                        </h2>
                        <p className="mt-0.5 text-[12px] text-muted">
                          {onTime.delivered
                            ? `${fmtPct(onTime.on_time / onTime.delivered)} average · ${fmtInt(onTime.on_time)} of ${fmtInt(onTime.delivered)} on time, by ${onTime.bucket} · target 95%`
                            : "No deliveries in this period"}
                        </p>
                      </div>
                      <nav className="flex gap-0.5 rounded-lg bg-white p-0.5" aria-label="Range">
                        {RANGES.map((r) => (
                          <Link
                            key={r.days}
                            href={tabHref("overview", r.days === 30 ? {} : { range: r.days })}
                            scroll={false}
                            aria-current={range === r.days ? "page" : undefined}
                            className={clsx("rounded-full px-3 py-1 text-[12px]", range === r.days ? "bg-panel font-medium text-ink" : "text-muted hover:text-ink")}
                          >
                            {r.label}
                          </Link>
                        ))}
                      </nav>
                    </div>
                    {onTime.delivered ? <OnTimeLine data={onTime} /> : <p className="py-10 text-center text-[13px] text-muted">No deliveries in this period.</p>}
                  </section>
                ) : (
                  <div />
                )}
                <div className="grid grid-cols-2 content-start gap-4">
                  <Tile label="Active" value={String(active.length)} note={brief ? `${brief.arriving_today} arriving today` : `${active.filter((s) => s.status === "out_for_delivery").length} out for delivery`} />
                  <Tile label="Completed" value={fmtInt(c.stats.completed_shipments)} note="all time" />
                  <Tile
                    label="Revenue · 30d"
                    value={fmtMoney(Number(brief?.revenue_30d ?? c.stats.revenue_30d ?? 0), true)}
                    note={brief?.revenue_change != null ? `${brief.revenue_change >= 0 ? "+" : "−"}${Math.abs(brief.revenue_change * 100).toFixed(1)}% vs prior 30d` : "delivered loads' charges"}
                    noteTone={brief?.revenue_change != null ? (brief.revenue_change >= 0 ? "ok" : "warn") : undefined}
                  />
                  <Tile
                    label="Avg charge / load"
                    value={brief?.avg_charge_30d != null ? fmtMoney(Number(brief.avg_charge_30d)) : "—"}
                    note={`${fmtInt(brief?.delivered_30d ?? 0)} delivered · 30 days`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,320px)] gap-5">
                <section className="rounded-3xl bg-panel p-5">
                  <CardHeader title="Active shipments" link={{ href: tabHref("shipments"), label: `All ${fmtInt(recent.counts.all ?? recent.total)}` }} />
                  <ShipmentRows items={active.slice(0, 6)} tz={tz} empty="No active shipments." />
                </section>
                <section className="rounded-3xl bg-panel p-5">
                  <CardHeader title="Conversations" link={{ href: tabHref("communication"), label: "Open inbox" }} />
                  <ConversationCards items={conversations?.slice(0, 3) ?? null} tz={tz} empty={`No conversations with ${c.name} yet.`} compact />
                </section>
              </div>
            </>
          )}

          {tab === "shipments" && shipmentsPage && (
            <>
              <nav className="flex flex-wrap gap-2" aria-label="Shipment status">
                {SHIPMENT_VIEWS.map((v) => {
                  const on = view === v.key;
                  return (
                    <Link key={v.key} href={tabHref("shipments", v.key === "all" ? {} : { view: v.key })} aria-current={on ? "page" : undefined} className={chip(on)}>
                      {on && <Check size={12} />}
                      {v.label} <span className={chipCount(on)}>{shipmentsPage.counts[v.key as keyof ShipmentPage["counts"]] ?? 0}</span>
                    </Link>
                  );
                })}
              </nav>
              <section className="overflow-hidden rounded-3xl bg-panel">
                <div className="px-5 pt-5">
                  <CardHeader title={view === "all" ? "All shipments" : SHIPMENT_VIEWS.find((v) => v.key === view)!.label} />
                </div>
                <div className="px-5 pb-2">
                  <ShipmentRows items={shipmentsPage.items} tz={tz} empty="No shipments in this view." />
                </div>
                <TablePager
                  page={page}
                  total={shipmentsPage.total}
                  pageSize={CUSTOMER_PAGE_SIZE}
                  noun="shipments"
                  href={(p) => tabHref("shipments", { ...(view === "all" ? {} : { view }), ...(p > 1 ? { page: p } : {}) })}
                />
              </section>
            </>
          )}

          {tab === "communication" && (
            <section className="rounded-3xl bg-panel p-5">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-[15px] font-medium">Conversations</h2>
                <span className="flex items-center gap-3">
                  <Link href={`/inbox?q=${encodeURIComponent(c.name)}`} className="inline-flex items-center gap-1 text-[12px] font-medium text-brand hover:underline">
                    Open inbox <ArrowRight size={13} />
                  </Link>
                  <ButtonLink href={composeHref(c.id, primary?.id)} size="sm" variant="primary">
                    <MessageSquare size={15} /> New message
                  </ButtonLink>
                </span>
              </div>
              <ConversationCards items={conversations} tz={tz} empty={`No conversations with ${c.name} yet.`} />
            </section>
          )}

          {tab === "documents" && documents && (
            <section className="rounded-3xl bg-panel p-5">
              <CardHeader title={`Documents on ${c.name}'s shipments`} link={{ href: "/documents", label: "Open documents" }} />
              <ul className="mt-3 space-y-2">
                {documents.items.map((d) => (
                  <li key={d.id} className="flex items-center gap-3 rounded-2xl bg-white px-4 py-3">
                    <FileText size={16} className="shrink-0 text-muted" />
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className="truncate text-[13px] font-medium">{d.filename}</p>
                      <p className="mt-0.5 text-[12px] text-muted">
                        {DOC_KINDS[d.kind] ?? d.kind}
                        {d.shipment_id && (
                          <>
                            {" · "}
                            <Link href={`/shipments/${d.shipment_id}`} className="font-mono hover:text-brand">
                              {d.shipment_number}
                            </Link>
                          </>
                        )}
                        {" · "}
                        {fmtDateWith(d.created_at, tz, { month: "short", day: "numeric", year: "numeric" })}
                      </p>
                    </div>
                    {d.status === "needs_review" && <Pill tone="warn">Needs review</Pill>}
                    <a href={d.download_path} className="rounded-full p-2 text-ink-2 hover:bg-panel" aria-label={`Download ${d.filename}`}>
                      <Download size={16} />
                    </a>
                  </li>
                ))}
                {documents.items.length === 0 && <li className="py-8 text-center text-[13px] text-muted">No documents on this customer&apos;s shipments yet.</li>}
              </ul>
            </section>
          )}

          {tab === "contracts" && <ContractsManager customerId={c.id} contracts={c.contracts} docs={uploadedDocs} canEdit={canEdit} />}

          {tab === "addresses" && <SitesManager customerId={c.id} sites={c.locations} canEdit={canEdit} />}
        </div>
      </div>
    </>
  );
}

function ShipmentRows({ items, tz, empty }: { items: Shipment[]; tz: string; empty: string }) {
  return (
    <ul className="mt-2 divide-y divide-line">
      {items.map((s) => (
        <li key={s.id}>
          <Link href={`/shipments/${s.id}`} className="-mx-2 flex items-center gap-4 rounded-xl px-2 py-2.5 hover:bg-white/70">
            <div className="min-w-0 flex-1 leading-tight">
              <p className="num text-[13px] font-medium">{s.number}</p>
              <p className="mt-0.5 truncate text-[12px] text-muted">
                {s.origin_city} → {s.destination_city}
              </p>
            </div>
            <StatusPill {...s} />
            <div className="w-24 text-right leading-tight">
              {s.status === "delivered" ? (
                <>
                  <p className={clsx("num text-[13px] font-medium", s.delay_minutes > 0 && "text-warn")}>{s.delay_minutes > 0 ? `${s.delay_minutes} min late` : "On time"}</p>
                  <p className="mt-0.5 text-[12px] text-muted">{fmtDateWith(s.delivery_window_start, tz, { month: "short", day: "numeric" })}</p>
                </>
              ) : (
                <>
                  <p className={clsx("num text-[13px] font-medium", s.risk_level !== "low" && "text-warn")}>{fmtTime(s.eta, tz)}</p>
                  <p className="mt-0.5 text-[12px] text-muted">ETA</p>
                </>
              )}
            </div>
          </Link>
        </li>
      ))}
      {items.length === 0 && <li className="py-6 text-[13px] text-muted">{empty}</li>}
    </ul>
  );
}

function ConversationCards({ items, tz, empty, compact }: { items: Conversation[] | null; tz: string; empty: string; compact?: boolean }) {
  if (items === null) return <p className="py-8 text-center text-[13px] text-muted">Conversations aren&apos;t available right now. Open the inbox to see them.</p>;
  return (
    <ul className="mt-3 space-y-2">
      {items.map((m) => (
        <li key={m.id}>
          <Link href={`/inbox?c=${m.id}`} className="flex items-start gap-3 rounded-2xl bg-white p-3 hover:ring-1 hover:ring-brand-200">
            <Avatar name={m.name} size={compact ? 32 : 36} />
            <div className="min-w-0 flex-1 leading-tight">
              <div className="flex items-baseline justify-between gap-2">
                <p className={clsx("truncate text-[13px]", m.unread ? "font-semibold" : "font-medium")}>{m.name}</p>
                <span className="num shrink-0 text-[12px] text-muted">{listTime(m.last_message_at, tz)}</span>
              </div>
              <p className="mt-0.5 truncate text-[12px] font-medium text-brand">
                {[channelLabel[m.channel] ?? m.channel, m.shipment_number || m.subject].filter(Boolean).join(" · ")}
                {m.status === "archived" && <span className="font-normal text-muted"> · Archived</span>}
              </p>
              <p className="mt-0.5 truncate text-[12px] text-ink-2">{m.last_preview}</p>
            </div>
          </Link>
        </li>
      ))}
      {items.length === 0 && <li className="py-6 text-center text-[13px] text-muted">{empty}</li>}
    </ul>
  );
}
