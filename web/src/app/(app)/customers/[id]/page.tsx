import clsx from "clsx";
import { ChevronLeft, ChevronRight, Download, Mail, MessageSquare, Pencil, Plus } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, ButtonLink, CompanyMark, Eyebrow, Panel, Pill, StatusPill, TabLink } from "@/components/ui";
import {
  api,
  ApiError,
  getMe,
  type Conversation,
  type Customer,
  type CustomerOnTime,
  type DocumentsPage,
  type Shipment,
  type ShipmentPage,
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
import { fmtDateWith, fmtInt, fmtPct, fmtTime } from "@/lib/format";
import { canOperate } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { ContractsManager, RenewBadge, SitesManager, TestReportButton } from "./Managers";
import { OnTimeLine } from "./OnTimeLine";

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

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-line py-3.5 text-[13px] last:border-b-0">
      <span className="text-muted">{k}</span>
      <span className="min-w-0 truncate text-right font-medium">{v}</span>
    </div>
  );
}

function Tile({ label, value, note, noteTone }: { label: string; value: string; note: string; noteTone?: "ok" | "muted" }) {
  return (
    <div className="rounded-3xl bg-panel p-5">
      <Eyebrow>{label}</Eyebrow>
      <p className="num mt-2 text-[30px] leading-none tracking-[-0.03em] font-light">{value}</p>
      <p className={clsx("mt-3 text-[12.5px]", noteTone === "ok" ? "text-ok" : "text-muted")}>{note}</p>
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
  let role = "viewer";
  try {
    const [customer, ships, me] = await Promise.all([
      api.customer(id),
      api.shipments({ customer_id: id, limit: 200 }),
      getMe().catch(() => null),
    ]);
    c = customer;
    recent = ships;
    role = me?.role ?? "viewer";
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 422)) notFound();
    return (
      <>
        <Topbar breadcrumb="Customers" title="Customer" back="/customers" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const canEdit = canOperate(role);
  const base = `/customers/${c.id}`;
  const tabHref = (t: CustomerTab, extra: Record<string, string | number> = {}) => {
    const qs = new URLSearchParams(Object.entries({ ...(t === "overview" ? {} : { tab: t }), ...extra }).map(([k, v]) => [k, String(v)]));
    return `${base}${qs.size ? `?${qs}` : ""}`;
  };

  // Tab data (only what the open tab needs).
  let onTime: CustomerOnTime | null = null;
  let shipmentsPage: ShipmentPage | null = null;
  let conversations: Conversation[] | null = null;
  let documents: DocumentsPage | null = null;
  let tabError: unknown = null;
  try {
    if (tab === "overview") onTime = await api.customerOnTime(c.id, range);
    if (tab === "shipments")
      shipmentsPage = await api.shipments({ customer_id: c.id, view, limit: CUSTOMER_PAGE_SIZE, offset: (page - 1) * CUSTOMER_PAGE_SIZE });
    if (tab === "documents" || tab === "contracts") documents = await api.documents({ customer_id: c.id });
  } catch (e) {
    tabError = e;
  }
  if (tab === "communication") {
    conversations = await api
      .conversations({ customer_id: c.id, status: "all", limit: 200 })
      .then((p) => p.items)
      .catch(() => null);
  }

  const shipments = recent.items;
  const active = shipments.filter((s) => !["delivered", "cancelled", "draft", "failed"].includes(s.status));
  const topLanes = lanes(shipments);
  const maxLane = topLanes[0]?.[1] ?? 1;
  const primary = c.contacts.find((p) => p.is_primary) ?? c.contacts[0];
  const healthy = c.health_score >= 80 ? "Healthy" : c.health_score >= 70 ? "Watch" : "At risk";
  const uploadedDocs = (documents?.items ?? []).filter((d) => d.source === "upload").map((d) => ({ id: d.id, filename: d.filename }));
  const renewing = c.contracts.filter((k) => k.renews_in_days !== null && k.renews_in_days !== undefined);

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
        titleAddon={<Pill tone={customerStatusTone[c.status]}>{customerStatusLabel[c.status]}</Pill>}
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

      <div className="grid grid-cols-[400px_1fr] gap-6">
        <Panel className="self-start p-6">
          <Eyebrow>Account health</Eyebrow>
          <p className="mt-2 flex items-baseline gap-2">
            <span className="num text-[64px] leading-none tracking-[-0.05em] font-light">{c.health_score}</span>
            <span className="text-[14px] text-muted">/ 100 · {healthy}</span>
          </p>
          <div className="mt-4 grid grid-cols-5 gap-1.5">
            {[0, 1, 2, 3, 4].map((i) => (
              <span key={i} className={clsx("h-1.5 rounded-full", i < Math.round(c.health_score / 20) ? "bg-[#84cc16]" : "bg-line-strong")} />
            ))}
          </div>
          <div className="mt-5">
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
            {c.headquarters && <Row k="Headquarters" v={c.headquarters} />}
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
            <Row k="Credit limit" v={money(c.credit_limit)} />
            <Row k="Locations" v={c.locations_summary || "—"} />
            <Row k="Prefers" v={c.contact_preference || "—"} />
          </div>

          <Eyebrow className="mt-6">Contacts</Eyebrow>
          <ul className="mt-2">
            {c.contacts.map((p) => (
              <li key={p.id} className="flex items-center gap-3 py-2.5">
                <Avatar name={p.name} size={40} />
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="font-medium">{p.name}</p>
                  <p className="truncate text-[12px] text-muted">{[p.title, p.role !== "primary" ? contactRoleLabel[p.role] : null].filter(Boolean).join(" · ")}</p>
                </div>
                {p.is_primary && (
                  <Pill tone="neutral" className="bg-white">
                    Primary
                  </Pill>
                )}
                <Link href={composeHref(c.id, p.id)} aria-label={`Message ${p.name}`} title={`Message ${p.name}`} className="rounded-full p-2 text-ink-2 hover:bg-white hover:text-brand">
                  <Mail size={17} />
                </Link>
              </li>
            ))}
            {c.contacts.length === 0 && <li className="py-2 text-[13px] text-muted">No contacts yet.</li>}
          </ul>

          <Eyebrow className="mt-6">Contracts</Eyebrow>
          <ul className="mt-2 space-y-2">
            {c.contracts.map((k) => (
              <li key={k.id} className="flex items-center justify-between gap-3 text-[13px]">
                <Link href={tabHref("contracts")} className="truncate font-medium hover:text-brand">
                  {k.name}
                </Link>
                <RenewBadge days={k.renews_in_days} />
              </li>
            ))}
            {c.contracts.length === 0 && <li className="text-[13px] text-muted">No contracts on file.</li>}
          </ul>

          <Eyebrow className="mt-6">Weekly on-time report</Eyebrow>
          <p className="mt-2 text-[13px] text-muted">
            {c.weekly_report
              ? `On · Mondays after 8:00 AM to ${primary?.email || "the primary contact"}`
              : "Off. Turn it on in Edit."}
          </p>
          {canEdit && primary?.email && (
            <div className="mt-3">
              <TestReportButton customerId={c.id} />
            </div>
          )}

          <Eyebrow className="mt-6">Top lanes · recent</Eyebrow>
          <ul className="mt-3 space-y-4">
            {topLanes.map(([lane, n]) => (
              <li key={lane}>
                <div className="flex justify-between text-[13px]">
                  <span className="font-medium">{lane}</span>
                  <span className="num text-muted">{n} loads</span>
                </div>
                <span className="mt-2 block h-1 rounded-full bg-line-strong">
                  <span className="block h-full rounded-full bg-ink" style={{ width: `${(n / maxLane) * 100}%` }} />
                </span>
              </li>
            ))}
            {topLanes.length === 0 && <li className="text-[13px] text-muted">No shipments yet.</li>}
          </ul>
        </Panel>

        <div className="min-w-0">
          <nav className="mb-6 flex gap-x-7 overflow-x-auto border-b border-line">
            {CUSTOMER_TABS.map((t) => (
              <TabLink
                key={t.key}
                href={tabHref(t.key)}
                active={tab === t.key}
                count={
                  t.key === "shipments"
                    ? recent.total
                    : t.key === "contracts"
                      ? c.contracts.length
                      : t.key === "addresses"
                        ? c.locations.length
                        : undefined
                }
              >
                {t.label}
              </TabLink>
            ))}
          </nav>

          {tabError ? <ApiErrorState error={tabError} /> : null}

          {tab === "overview" && (
            <>
              {renewing.length > 0 && (
                <div className="mb-5 flex items-center gap-3 rounded-2xl bg-warn-bg px-4 py-3 text-[13px] text-warn">
                  {renewing.map((k) => `${k.name} renews ${k.renews_in_days! < 0 ? `${-k.renews_in_days!} days ago` : `in ${k.renews_in_days} days`}`).join(" · ")}
                </div>
              )}
              <div className="grid grid-cols-4 gap-5">
                <Tile label="Active" value={String(active.length)} note={`${active.filter((s) => s.status === "out_for_delivery").length} out for delivery`} />
                <Tile label="Completed" value={String(c.stats.completed_shipments)} note="all time" />
                <Tile label="On-time" value={fmtPct(c.stats.on_time_rate)} note="delivered in window" noteTone="ok" />
                <Tile label="Health" value={String(c.health_score)} note={healthy} />
              </div>

              {onTime && (
                <Panel className="mt-5 p-6">
                  <div className="mb-3 flex items-center justify-between">
                    <div>
                      <p className="text-[16px] font-medium">On-time delivery</p>
                      <p className="text-[12.5px] text-muted">
                        {onTime.delivered
                          ? `${fmtPct(onTime.on_time / onTime.delivered)} · ${fmtInt(onTime.on_time)} of ${fmtInt(onTime.delivered)} delivered on time, by ${onTime.bucket}`
                          : "No deliveries in this period"}
                      </p>
                    </div>
                    <nav className="flex gap-1 rounded-full bg-white p-1" aria-label="Range">
                      {RANGES.map((r) => (
                        <Link
                          key={r.days}
                          href={tabHref("overview", r.days === 30 ? {} : { range: r.days })}
                          scroll={false}
                          className={clsx("rounded-full px-3.5 py-1.5 text-[12.5px]", range === r.days ? "bg-ink font-medium text-white" : "text-muted hover:text-ink")}
                        >
                          {r.label}
                        </Link>
                      ))}
                    </nav>
                  </div>
                  {onTime.delivered ? <OnTimeLine data={onTime} /> : <p className="py-10 text-center text-muted">No deliveries in this period.</p>}
                </Panel>
              )}

              <Panel className="mt-5 p-6">
                <div className="flex items-center justify-between">
                  <p className="text-[16px] font-medium">Active shipments</p>
                  <Link href={tabHref("shipments")} className="text-[13px] font-medium text-brand">
                    All shipments →
                  </Link>
                </div>
                <ShipmentRows items={active.slice(0, 6)} tz={tz} empty="No active shipments." />
              </Panel>
            </>
          )}

          {tab === "shipments" && shipmentsPage && (
            <>
              <nav className="mb-4 flex flex-wrap gap-1 rounded-full bg-panel p-1" aria-label="Shipment status">
                {SHIPMENT_VIEWS.map((v) => (
                  <Link
                    key={v.key}
                    href={tabHref("shipments", v.key === "all" ? {} : { view: v.key })}
                    className={clsx("rounded-full px-4 py-2 text-[13px]", view === v.key ? "bg-white font-medium shadow-card" : "text-muted hover:text-ink")}
                  >
                    {v.label} <span className="num text-muted">{shipmentsPage.counts[v.key as keyof ShipmentPage["counts"]] ?? 0}</span>
                  </Link>
                ))}
              </nav>
              <Panel className="px-6 py-2">
                <ShipmentRows items={shipmentsPage.items} tz={tz} empty="No shipments in this view." />
              </Panel>
              <Pager
                page={page}
                total={shipmentsPage.total}
                href={(p) => tabHref("shipments", { ...(view === "all" ? {} : { view }), ...(p > 1 ? { page: p } : {}) })}
                noun="shipments"
              />
            </>
          )}

          {tab === "communication" && (
            <Panel className="p-6">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-[16px] font-medium">Conversations</p>
                <span className="flex gap-2">
                  <ButtonLink href={`/inbox?q=${encodeURIComponent(c.name)}`} size="sm">
                    Open inbox
                  </ButtonLink>
                  <ButtonLink href={composeHref(c.id, primary?.id)} size="sm" variant="primary">
                    <MessageSquare size={15} /> New message
                  </ButtonLink>
                </span>
              </div>
              {conversations === null ? (
                <p className="py-8 text-center text-[13px] text-muted">Conversations aren&apos;t available right now. Open the inbox to see them.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {conversations.map((m) => (
                    <li key={m.id}>
                      <Link href={`/inbox?c=${m.id}`} className="flex items-center gap-4 py-3.5 hover:bg-panel/60">
                        <Avatar name={m.name} size={36} />
                        <div className="min-w-0 flex-1 leading-tight">
                          <p className={clsx("truncate", m.unread ? "font-semibold" : "font-medium")}>
                            {m.name}
                            {m.subject ? <span className="font-normal text-muted"> · {m.subject}</span> : null}
                          </p>
                          <p className="truncate text-[12.5px] text-muted">{m.last_preview}</p>
                        </div>
                        <div className="text-right text-[12px] leading-tight text-muted">
                          <p>{channelLabel[m.channel] ?? m.channel}</p>
                          <p className="num">{fmtDateWith(m.last_message_at, tz, { month: "short", day: "numeric" })} · {fmtTime(m.last_message_at, tz)}</p>
                        </div>
                        {m.status === "archived" && <Pill tone="neutral">Archived</Pill>}
                      </Link>
                    </li>
                  ))}
                  {conversations.length === 0 && <li className="py-8 text-center text-[13px] text-muted">No conversations with {c.name} yet.</li>}
                </ul>
              )}
            </Panel>
          )}

          {tab === "documents" && documents && (
            <Panel className="p-6">
              <p className="mb-2 text-[16px] font-medium">Documents on {c.name}&apos;s shipments</p>
              <ul className="divide-y divide-line">
                {documents.items.map((d) => (
                  <li key={d.id} className="flex items-center gap-4 py-3.5">
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className="truncate font-medium">{d.filename}</p>
                      <p className="text-[12.5px] text-muted">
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
                    <a href={d.download_path} className="rounded-full p-2 text-ink-2 hover:bg-white" aria-label={`Download ${d.filename}`}>
                      <Download size={17} />
                    </a>
                  </li>
                ))}
                {documents.items.length === 0 && <li className="py-8 text-center text-[13px] text-muted">No documents on this customer&apos;s shipments yet.</li>}
              </ul>
            </Panel>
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
          <Link href={`/shipments/${s.id}`} className="flex items-center gap-4 py-3.5 hover:bg-panel/60">
            <div className="flex-1 leading-tight">
              <p className="font-mono text-[13px] font-medium">{s.number}</p>
              <p className="text-[12.5px] text-muted">
                {s.origin_city} → {s.destination_city}
              </p>
            </div>
            <StatusPill {...s} />
            <div className="w-28 text-right leading-tight">
              {s.status === "delivered" ? (
                <>
                  <p className={clsx("num font-medium", s.delay_minutes > 0 && "text-warn")}>{s.delay_minutes > 0 ? `${s.delay_minutes} min late` : "On time"}</p>
                  <p className="text-[11.5px] text-muted">{fmtDateWith(s.delivery_window_start, tz, { month: "short", day: "numeric" })}</p>
                </>
              ) : (
                <>
                  <p className={clsx("num font-medium", s.risk_level !== "low" && "text-warn")}>{fmtTime(s.eta, tz)}</p>
                  <p className="text-[11.5px] text-muted">ETA</p>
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

function Pager({ page, total, href, noun }: { page: number; total: number; href: (p: number) => string; noun: string }) {
  const pages = Math.max(1, Math.ceil(total / CUSTOMER_PAGE_SIZE));
  const from = total ? (page - 1) * CUSTOMER_PAGE_SIZE + 1 : 0;
  const to = Math.min(total, page * CUSTOMER_PAGE_SIZE);
  return (
    <div className="mt-4 flex items-center justify-between px-2 text-[13px] text-muted">
      <p>
        Showing <span className="num font-medium text-ink">{from}–{to}</span> of {fmtInt(total)} {noun}
      </p>
      {pages > 1 && (
        <nav className="flex items-center gap-2" aria-label="Pagination">
          <Link href={href(Math.max(1, page - 1))} aria-label="Previous page" className="p-2 text-ink">
            <ChevronLeft size={16} />
          </Link>
          <span className="num">
            {page} / {pages}
          </span>
          <Link href={href(Math.min(pages, page + 1))} aria-label="Next page" className="p-2 text-ink">
            <ChevronRight size={16} />
          </Link>
        </nav>
      )}
    </div>
  );
}
