import clsx from "clsx";
import { ArrowRight, Check, Plus, Truck, X } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { AssignDriver, type DriverOption } from "@/components/dispatch/AssignDriver";
import { AutoAssignButton } from "@/components/dispatch/AutoAssignButton";
import { DriverTimeline } from "@/components/DriverTimeline";
import { MapView, type MapLine, type MapPoint } from "@/components/MapView";
import { SearchBox, Topbar } from "@/components/shell/Topbar";
import { AgentOrb, Avatar, ButtonLink, CompanyMark, RiskMeter, shipmentDriverPhoto, StatusPill } from "@/components/ui";
import { api, getMe, type Shipment, type Suggestion } from "@/lib/api";
import { fmtDay, fmtInt, fmtTime, fmtWindow } from "@/lib/format";
import { DRIVER_STATUS } from "@/lib/fleet";
import { alongPath, coord } from "@/lib/geo";
import { canOperate } from "@/lib/roles";
import { roadPaths } from "@/lib/routing";
import { getTimeZone } from "@/lib/timezone";

import { hourLabel, timelineWindow } from "@/lib/timeline";

import { AgentPanel } from "./AgentPanel";

export const metadata = { title: "Dispatch" };

const QUEUES = [
  { key: "all", label: "All", title: "Every active load" },
  { key: "at_risk", label: "At risk", title: "Medium or high risk of missing the window" },
  { key: "priority", label: "Priority", title: "Needs a decision: at risk, unassigned or failed" },
] as const;
const DISPATCH_AGENTS = ["dispatch", "route", "exception"];
type QueueKey = (typeof QUEUES)[number]["key"];

const MAP_ROUTES = 8;
const LATE = "#e5484d";
const ON_TIME = "#0e0e12";

const dispatchHref = (queue: QueueKey, selected?: string) => `/dispatch?queue=${queue}${selected ? `&selected=${selected}` : ""}`;

async function QueueCard({ s, queue, selected, aiMatch }: { s: Shipment; queue: QueueKey; selected: boolean; aiMatch: boolean }) {
  const tz = await getTimeZone();
  const late = s.delay_minutes > 0 || s.risk_level !== "low";
  return (
    <Link
      href={dispatchHref(queue, s.id)}
      scroll={false}
      aria-current={selected ? "true" : undefined}
      className={clsx(
        "flex flex-col gap-3 rounded-[20px] border-[1.5px] p-4 transition",
        selected ? "border-brand bg-white shadow-[0_10px_24px_-12px_rgba(37,99,235,0.35)]" : "border-transparent bg-panel hover:bg-panel-2",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="num text-[12px] font-medium">{s.number}</span>
        <StatusPill {...s} />
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <CompanyMark name={s.customer_name} size={28} />
        <span className="truncate text-[13px] font-semibold">{s.customer_name}</span>
        <span className="shrink-0 text-[12px] text-muted">· {s.pallets} pallets</span>
      </div>
      <ol className={clsx("relative flex flex-col gap-2.5 rounded-[10px] p-3 pl-8 text-[13px] leading-4 font-medium", selected ? "bg-panel" : "bg-white")}>
        <span aria-hidden className="absolute top-[18px] bottom-[18px] left-[15px] w-px bg-line-strong" />
        <li className="relative flex justify-between gap-2">
          <span aria-hidden className="absolute top-1 -left-[20px] h-2 w-2 rounded-full bg-ink" />
          <span className="truncate">
            {s.origin_city}, {s.origin_region}
          </span>
          <time className="num shrink-0 text-[12px] text-muted">{fmtTime(s.pickup_window_start, tz)}</time>
        </li>
        <li className="relative flex justify-between gap-2">
          <span aria-hidden className="absolute top-1 -left-[20px] h-2 w-2 rounded-full border-[1.5px] border-brand bg-white" />
          <span className="truncate">
            {s.destination_city}, {s.destination_region}
          </span>
          <time className={clsx("num shrink-0 text-[12px]", late ? "text-warn" : "text-muted")}>{fmtTime(s.eta, tz)}</time>
        </li>
      </ol>
      <div className="flex items-center justify-between gap-2">
        {s.driver_name ? (
          <span className="flex min-w-0 items-center gap-2 text-[12px] font-medium text-ink-2">
            <Avatar name={s.driver_name} size={24} src={shipmentDriverPhoto(s)} />
            <span className="truncate">{s.driver_name}</span>
          </span>
        ) : (
          <span className="text-[12px] font-medium text-brand">Unassigned{aiMatch ? " · AI match ready" : ""}</span>
        )}
        <RiskMeter level={s.risk_level} />
      </div>
    </Link>
  );
}

/** Queue routes on the map; the selected shipment's route is drawn on top, in brand colour. */
async function mapData(items: Shipment[], selected: Shipment | undefined): Promise<{ points: MapPoint[]; lines: MapLine[] }> {
  const shown = items.slice(0, MAP_ROUTES);
  if (selected && !shown.some((s) => s.id === selected.id)) shown.push(selected);
  const roads = await roadPaths(shown.map((s) => [coord(s.origin_city), coord(s.destination_city)]));
  const points: MapPoint[] = [{ lng: -122.2711, lat: 37.8044, kind: "depot" }];
  const lines: MapLine[] = [];
  let selectedLine: MapLine | null = null;
  shown.forEach((s, i) => {
    const road = roads[i]!;
    const late = s.delay_minutes > 0 || s.status === "failed";
    const isSelected = s.id === selected?.id;
    if (isSelected) selectedLine = { coords: road, color: "#2563eb", width: 6 };
    else lines.push({ coords: road, color: late ? LATE : ON_TIME, width: 3 });
    const [lng, lat] = alongPath(road, 0.4 + (i % 3) * 0.15);
    points.push({ lng, lat, kind: isSelected ? "alert" : "vehicle" });
  });
  if (selectedLine) lines.push(selectedLine);
  return { points, lines };
}

/** The selected load, floating over the bottom-right of the map like the reference's route card. */
async function SelectedShipment({ id, queue, canAct }: { id: string; queue: QueueKey; canAct: boolean }) {
  const tz = await getTimeZone();
  let s: Shipment;
  try {
    s = await api.shipment(id);
  } catch {
    return null;
  }
  const delay = s.delay_minutes || 0;
  let drivers: DriverOption[] = [];
  if (!s.driver_name && canAct && !["delivered", "cancelled"].includes(s.status)) {
    const page = await api.drivers().catch(() => null);
    drivers = (page?.items ?? [])
      .filter((d) => !d.onboarding && d.status !== "onboarding")
      .sort((a, b) => Number(b.status === "available") - Number(a.status === "available"))
      .map((d) => ({ id: d.id, name: d.name, note: [DRIVER_STATUS[d.status]?.label ?? d.status, d.vehicle?.code].filter(Boolean).join(" · ") }));
  }
  return (
    <section aria-label={`Selected shipment ${s.number}`} className="absolute right-4 bottom-4 z-10 flex w-[300px] flex-col gap-3 rounded-3xl bg-white p-4 shadow-pop">
      <div className="flex items-center gap-2">
        <p className="num min-w-0 flex-1 truncate text-[13px] font-semibold">{s.number}</p>
        <StatusPill {...s} />
        <Link href={dispatchHref(queue, "none")} scroll={false} aria-label="Close" className="-mr-1 flex h-7 w-7 items-center justify-center rounded-full text-muted hover:bg-panel hover:text-ink">
          <X size={15} />
        </Link>
      </div>
      <p className="-mt-1 flex min-w-0 items-center gap-2 text-[12px] text-muted">
        <CompanyMark name={s.customer_name} size={20} />
        <span className="truncate">
          {s.customer_name} · {s.origin_city} → {s.destination_city}
        </span>
      </p>

      <dl className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3 rounded-xl bg-panel px-3 py-2.5">
          <div className="leading-4">
            <dt className="text-[12px] font-medium">Delivery window</dt>
            <dd className="text-[12px] text-muted">{fmtDay(s.delivery_window_start, tz)}</dd>
          </div>
          <dd className="num text-[15px] font-semibold tracking-[-0.01em]">{fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}</dd>
        </div>
        <div className={clsx("flex items-center justify-between gap-3 rounded-xl px-3 py-2.5", delay > 0 ? "bg-bad-bg" : "bg-brand-50")}>
          <div className="leading-4">
            <dt className="text-[12px] font-medium">ETA</dt>
            <dd className={clsx("text-[12px]", delay > 0 ? "text-bad" : "text-muted")}>{delay > 0 ? `+${delay} min vs plan` : s.eta ? "On plan" : "Not tracked yet"}</dd>
          </div>
          <dd className={clsx("num text-[24px] leading-7 font-semibold tracking-[-0.02em]", delay > 0 ? "text-bad" : "text-brand")}>{s.eta ? fmtTime(s.eta, tz) : "—"}</dd>
        </div>
      </dl>

      {s.driver_name ? (
        <p className="flex items-center gap-2 text-[12px]">
          <Truck size={14} className="shrink-0 text-muted" />
          <span className="min-w-0 truncate">
            <span className="font-medium">{s.driver_name}</span>
            {s.vehicle_label && <span className="text-muted"> · {s.vehicle_label}</span>}
            <span className="text-muted">
              {" "}
              · {s.pallets} pallets · {fmtInt(s.weight_lb)} lb
            </span>
          </span>
        </p>
      ) : canAct && drivers.length > 0 ? (
        <AssignDriver shipmentId={s.id} drivers={drivers} />
      ) : (
        <p className="text-[12px] text-muted">No driver assigned yet.</p>
      )}
      {s.status_note && <p className="line-clamp-2 rounded-xl bg-warn-bg px-3 py-2 text-[12px] text-warn">{s.status_note}</p>}

      <div className="flex items-center gap-2">
        <Link href={`/shipments/${s.id}`} className="flex h-[30px] items-center gap-1 rounded-full bg-ink px-3 text-[12px] font-medium text-white hover:bg-ink-2">
          Open shipment <ArrowRight size={13} />
        </Link>
        <Link href={`/tracking?selected=${s.id}`} className="flex h-[30px] items-center rounded-full border border-line-strong bg-white px-3 text-[12px] font-medium hover:bg-panel">
          Track
        </Link>
      </div>
    </section>
  );
}

export default async function DispatchPage({ searchParams }: { searchParams: Promise<{ queue?: string; selected?: string }> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  let queue: Shipment[];
  let counts;
  try {
    const page = await api.shipments({ view: "active", limit: 200 });
    counts = page.counts;
    queue = page.items.filter((s) => !["delivered", "cancelled"].includes(s.status));
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Shipments / Dispatch" title="Dispatch" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const me = await getMe();
  const canAct = canOperate(me.role);
  // The panel shows every agent action that moves loads: driver assignments (Dispatch agent),
  // stop re-orders (Route agent) and rebookings (Exception agent), oldest first.
  const [timelineRes, openRes] = await Promise.allSettled([api.dispatchTimeline(tz), api.suggestions({ status: "open", actionable: true, limit: 50 })]);
  const timeline = timelineRes.status === "fulfilled" ? timelineRes.value : null;
  const hours = timeline ? timelineWindow(timeline) : null;
  const open: Suggestion[] | null =
    openRes.status === "fulfilled" ? openRes.value.items.filter((s) => DISPATCH_AGENTS.includes(s.agent)).slice(0, 8) : null;
  const assignIds = (open ?? []).filter((s) => s.kind === "assign_driver").map((s) => s.id);
  const aiRefs = new Set((open ?? []).map((s) => s.ref).filter(Boolean));

  // Loads still on the road come first: those are the ones a reroute or reassignment can save.
  const moving = (s: Shipment) => ["picked_up", "in_transit", "out_for_delivery"].includes(s.status);
  const needDecision = queue
    .filter((s) => s.risk_level !== "low" || s.status === "booked" || s.status === "failed")
    .sort((a, b) => Number(moving(b)) - Number(moving(a)));
  const atRisk = queue.filter((s) => s.risk_level !== "low");
  // "All" leads with the loads that need a decision, like the reference's AI-priority order.
  const lists = { priority: needDecision, at_risk: atRisk, all: [...needDecision, ...queue.filter((s) => !needDecision.includes(s))] };
  const queueKey: QueueKey = QUEUES.find((q) => q.key === sp.queue)?.key ?? "all";
  const shownQueue = lists[queueKey];
  // The selected shipment (?selected=), else the first in this queue; "none" closes the card.
  const selected =
    sp.selected === "none" ? undefined : (shownQueue.find((s) => s.id === sp.selected) ?? queue.find((s) => s.id === sp.selected) ?? shownQueue[0]);
  const map = await mapData(shownQueue, selected);
  const onMap = Math.min(shownQueue.length, MAP_ROUTES);

  return (
    <>
      <Topbar
        breadcrumb="Shipments / Dispatch"
        title="Dispatch"
        actions={
          <>
            <SearchBox />
            <Link
              href="/agents/dispatch"
              className="flex h-10 items-center gap-2 rounded-full bg-brand-50 pr-4 pl-2 text-[12px] font-medium hover:bg-brand-100"
              title="Open the Dispatch agent"
            >
              <AgentOrb size={26} />
              <span className="num">Watching {fmtInt(queue.length)} loads</span>
              <span aria-hidden className="h-3 w-px bg-brand-200" />
              <span className="num text-brand-600">
                {open?.length ?? 0} approval{open?.length === 1 ? "" : "s"}
              </span>
            </Link>
            {canAct && assignIds.length > 0 && <AutoAssignButton ids={assignIds} />}
            <ButtonLink href="/shipments/new" variant="primary">
              <Plus size={18} /> New shipment
            </ButtonLink>
          </>
        }
      />

      <div className="grid gap-5 xl:h-[calc(100dvh-152px)] xl:min-h-[680px] xl:grid-cols-[320px_minmax(0,1fr)_344px]">
        {/* Queue */}
        <section className="flex min-h-0 flex-col gap-3 max-xl:max-h-[720px]">
          <header className="flex flex-col gap-1">
            <h2 className="text-[15px] leading-5 font-medium">Dispatch queue</h2>
            <p className="text-[12px] leading-4 text-muted">
              {queue.length} loads · {needDecision.length} need a decision today
            </p>
          </header>
          <nav className="flex flex-wrap gap-2" aria-label="Queue">
            {QUEUES.map((q) => {
              const on = queueKey === q.key;
              return (
                <Link
                  key={q.key}
                  href={dispatchHref(q.key)}
                  scroll={false}
                  aria-current={on ? "page" : undefined}
                  title={q.title}
                  className={clsx(
                    "flex h-[30px] items-center gap-2 rounded-full px-3 text-[12px] font-medium",
                    on ? "bg-ink text-white" : "border border-line bg-white hover:bg-panel",
                  )}
                >
                  {on && <Check size={12} />}
                  {q.label}
                  <span className={clsx("num rounded-full px-1 leading-4", on ? "bg-[#1e1e22] text-[#a1a1a8]" : "bg-panel-2 text-muted")}>{lists[q.key].length}</span>
                </Link>
              );
            })}
          </nav>
          <div className="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto px-1 pb-6 [scrollbar-width:none]">
            <ul className="flex flex-col gap-3">
              {shownQueue.map((s) => (
                <li key={s.id}>
                  <QueueCard s={s} queue={queueKey} selected={s.id === selected?.id} aiMatch={!s.driver_name && aiRefs.has(s.number)} />
                </li>
              ))}
            </ul>
            {shownQueue.length === 0 && <p className="rounded-[20px] bg-panel p-6 text-center text-[13px] text-muted">Nothing here.</p>}
            <Link href="/shipments" className="flex items-center justify-center gap-1 py-1 text-[12px] font-medium text-brand hover:underline">
              View all {fmtInt(counts.all)} in Shipments <ArrowRight size={13} />
            </Link>
          </div>
        </section>

        {/* Map and timeline */}
        <div className="flex min-h-0 min-w-0 flex-col gap-5">
          <div className="relative min-h-[420px] flex-1 overflow-hidden rounded-3xl bg-panel">
            <MapView className="absolute inset-0" points={map.points} lines={map.lines} padding={{ top: 80, bottom: 60, left: 60, right: selected ? 360 : 80 }} />
            <div className="pointer-events-none absolute top-4 left-4 flex flex-wrap gap-2 pr-20 text-[12px] font-medium">
              <span className="flex h-[30px] items-center gap-2 rounded-full bg-ink px-3 text-white" title="Routes drawn: the first loads of this queue">
                <Check size={12} /> Routes
                <span className="num rounded-full bg-[#1e1e22] px-1 leading-4 text-[#a1a1a8]">{onMap}</span>
              </span>
              <span className="flex h-[30px] items-center gap-2 rounded-full bg-white px-3 shadow-card">
                On the road <span className="num rounded-full bg-panel-2 px-1 leading-4 text-muted">{fmtInt(counts.in_transit)}</span>
              </span>
              <span className="flex h-[30px] items-center gap-2 rounded-full bg-white px-3 shadow-card">
                Delayed <span className="num rounded-full bg-panel-2 px-1 leading-4 text-muted">{fmtInt(counts.delayed)}</span>
              </span>
              <span className="flex h-[30px] items-center gap-2 rounded-full bg-white px-3 shadow-card">
                At risk <span className="num rounded-full bg-panel-2 px-1 leading-4 text-muted">{fmtInt(counts.at_risk)}</span>
              </span>
            </div>
            <div className="absolute bottom-4 left-4 flex h-[30px] items-center gap-4 rounded-full bg-white px-3 text-[12px] shadow-card">
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-ink" /> On time
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ background: LATE }} /> Delayed
              </span>
              {selected && (
                <span className="flex items-center gap-1.5 font-medium text-brand">
                  <span className="h-1 w-4 rounded-full bg-brand" /> {selected.number}
                </span>
              )}
            </div>
            {selected && <SelectedShipment key={selected.id} id={selected.id} queue={queueKey} canAct={canAct} />}
          </div>

          <section className="flex h-[256px] shrink-0 flex-col gap-3 overflow-hidden rounded-3xl bg-panel py-4">
            <header className="flex items-start justify-between gap-4 px-5">
              <div className="min-w-0 leading-tight">
                <h2 className="text-[15px] leading-5 font-medium">Driver timeline</h2>
                <p className="truncate text-[12px] leading-4 text-muted">
                  Today{hours ? ` · ${hourLabel(hours[0])} to ${hourLabel(hours[1])}` : ""} · {timeline ? `${timeline.rows.length} drivers · ` : ""}AI suggestions are dashed
                </p>
              </div>
              <Link href="/drivers?status=available" className="flex shrink-0 items-center gap-1 text-[12px] font-medium text-brand hover:underline">
                Available drivers <ArrowRight size={13} />
              </Link>
            </header>
            {timeline ? (
              <div className="min-h-0 flex-1 overflow-auto px-3">
                <div className="min-w-[640px]">
                  <DriverTimeline data={timeline} focus="today" legend={false} headerClassName="sticky top-0 z-30 bg-panel" window={hours ?? undefined} />
                </div>
              </div>
            ) : (
              <p className="mx-5 rounded-2xl bg-white p-6 text-center text-[13px] text-muted">The timeline couldn&apos;t load. Refresh to try again.</p>
            )}
          </section>
        </div>

        <AgentPanel open={open} canAct={canAct} />
      </div>
    </>
  );
}
