import clsx from "clsx";
import { ArrowRight, Check, MapPin, Package, Plus, Truck } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DriverTimeline } from "@/components/DriverTimeline";
import { MapView, type MapLine, type MapPoint } from "@/components/MapView";
import { SearchBox, Topbar } from "@/components/shell/Topbar";
import { Avatar, ButtonLink, CompanyMark, Eyebrow, Panel, RiskMeter, StatusPill } from "@/components/ui";
import { api, type Shipment } from "@/lib/api";
import { fmtDay, fmtInt, fmtTime, fmtWindow } from "@/lib/format";
import { alongPath, coord } from "@/lib/geo";
import { roadPaths } from "@/lib/routing";
import { getTimeZone } from "@/lib/timezone";

import { AgentPanel } from "./AgentPanel";

export const metadata = { title: "Dispatch" };

const QUEUES = [
  { key: "priority", label: "Needs a decision" },
  { key: "at_risk", label: "At risk" },
  { key: "all", label: "All" },
] as const;
type QueueKey = (typeof QUEUES)[number]["key"];

const dispatchHref = (queue: QueueKey, selected?: string) => `/dispatch?queue=${queue}${selected ? `&selected=${selected}` : ""}`;

async function QueueCard({ s, queue, selected }: { s: Shipment; queue: QueueKey; selected: boolean }) {
  const tz = await getTimeZone();
  return (
    <Link
      href={dispatchHref(queue, s.id)}
      scroll={false}
      aria-current={selected ? "true" : undefined}
      className={clsx(
        "block rounded-2xl bg-white p-4 shadow-card transition hover:-translate-y-px hover:shadow-pop",
        selected && "ring-2 ring-brand",
      )}
    >
      <div className="flex items-center justify-between">
        <span className="font-mono text-[14px] font-medium">{s.number}</span>
        <StatusPill {...s} />
      </div>
      <div className="mt-3 flex items-center gap-2.5">
        <CompanyMark name={s.customer_name} size={30} />
        <span className="font-medium">{s.customer_name}</span>
        <span className="text-[13.5px] text-muted">· {s.pallets} pallets</span>
      </div>
      <div className="relative mt-3 space-y-2 rounded-xl bg-panel p-3 pl-8 text-[14.5px]">
        <span className="absolute top-[18px] bottom-[18px] left-[15px] w-px bg-line-strong" />
        <p className="relative flex justify-between">
          <span className="absolute top-1.5 -left-[21px] h-2.5 w-2.5 rounded-full bg-ink" />
          {s.origin_city}, {s.origin_region}
          <span className="num text-muted">{fmtTime(s.pickup_window_start, tz)}</span>
        </p>
        <p className="relative flex justify-between">
          <span className="absolute top-1.5 -left-[21px] h-2.5 w-2.5 rounded-full border-2 border-brand bg-white" />
          {s.destination_city}, {s.destination_region}
          <span className={clsx("num", s.delay_minutes > 0 || s.risk_level !== "low" ? "text-warn" : "text-muted")}>{fmtTime(s.eta, tz)}</span>
        </p>
      </div>
      <div className="mt-3 flex items-center justify-between">
        {s.driver_name ? (
          <span className="flex items-center gap-2 text-[14px] text-ink-2">
            <Avatar name={s.driver_name} size={26} />
            {s.driver_name}
          </span>
        ) : (
          <span className="text-[13.5px] text-muted">Unassigned</span>
        )}
        <RiskMeter level={s.risk_level} />
      </div>
    </Link>
  );
}

/** Queue routes on the map; the selected shipment's route is drawn on top, in brand colour. */
async function mapData(items: Shipment[], selected: Shipment | undefined): Promise<{ points: MapPoint[]; lines: MapLine[] }> {
  const shown = items.slice(0, 8);
  if (selected && !shown.some((s) => s.id === selected.id)) shown.push(selected);
  const roads = await roadPaths(shown.map((s) => [coord(s.origin_city), coord(s.destination_city)]));
  const points: MapPoint[] = [{ lng: -122.2711, lat: 37.8044, kind: "depot" }];
  const lines: MapLine[] = [];
  let selectedLine: MapLine | null = null;
  shown.forEach((s, i) => {
    const road = roads[i]!;
    const late = s.delay_minutes > 0 || s.status === "failed";
    const isSelected = s.id === selected?.id;
    if (isSelected) selectedLine = { coords: road, color: "#5b3cf2", width: 6 };
    else lines.push({ coords: road, color: late ? "#f2a19b" : "#a9a9b4", width: 3 });
    const [lng, lat] = alongPath(road, 0.4 + (i % 3) * 0.15);
    points.push({ lng, lat, kind: isSelected ? "alert" : "vehicle" });
  });
  if (selectedLine) lines.push(selectedLine);
  return { points, lines };
}

async function SelectedShipment({ id }: { id: string }) {
  const tz = await getTimeZone();
  let s: Shipment;
  try {
    s = await api.shipment(id);
  } catch {
    return null;
  }
  const events = [...s.events].reverse().slice(0, 4);
  const delay = s.delay_minutes || 0;
  return (
    <Panel className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-mono text-[15px] font-medium">{s.number}</p>
          <p className="mt-0.5 flex items-center gap-2 truncate text-[14px] text-muted">
            <CompanyMark name={s.customer_name} size={22} /> {s.customer_name}
          </p>
        </div>
        <StatusPill {...s} />
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-white p-3 shadow-card">
          <Eyebrow>Delivery window</Eyebrow>
          <p className="num mt-1 text-[15px] font-medium">{fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}</p>
          <p className="text-[12.5px] text-muted">{fmtDay(s.delivery_window_start, tz)}</p>
        </div>
        <div className="rounded-xl bg-white p-3 shadow-card">
          <Eyebrow>ETA</Eyebrow>
          <p className={clsx("num mt-1 text-[15px] font-medium", delay > 0 && "text-bad")}>{fmtTime(s.eta, tz)}</p>
          <p className={clsx("text-[12.5px]", delay > 0 ? "text-bad" : "text-muted")}>{delay > 0 ? `+${delay} min vs plan` : "On plan"}</p>
        </div>
      </div>

      <ul className="mt-4 space-y-2.5 text-[14px]">
        <li className="flex gap-2.5">
          <MapPin size={16} className="mt-0.5 shrink-0 text-muted" />
          <span>
            {s.origin_name} · {s.origin_city}, {s.origin_region}
            <span className="block text-[12.5px] text-muted">
              Pickup {fmtDay(s.pickup_window_start, tz)} · {fmtWindow(s.pickup_window_start, s.pickup_window_end, tz)}
            </span>
          </span>
        </li>
        <li className="flex gap-2.5">
          <MapPin size={16} className="mt-0.5 shrink-0 text-brand" />
          <span>
            {s.destination_name} · {s.destination_city}, {s.destination_region}
            {s.destination_contact && <span className="block text-[12.5px] text-muted">Contact {s.destination_contact}</span>}
          </span>
        </li>
        <li className="flex gap-2.5">
          <Truck size={16} className="mt-0.5 shrink-0 text-muted" />
          <span>
            {s.driver_name || "No driver assigned"}
            {s.vehicle_label && <span className="text-muted"> · {s.vehicle_label}</span>}
            {s.route_label && <span className="block text-[12.5px] text-muted">{s.route_label}{s.distance_mi ? ` · ${s.distance_mi} mi` : ""}</span>}
          </span>
        </li>
        <li className="flex gap-2.5">
          <Package size={16} className="mt-0.5 shrink-0 text-muted" />
          <span>
            {s.pallets} pallets · {fmtInt(s.weight_lb)} lb{s.commodity ? ` · ${s.commodity}` : ""}
            {s.tracking_number && (
              <span className="block font-mono text-[12.5px] text-muted">
                {s.carrier.toUpperCase()} {s.tracking_number}
              </span>
            )}
          </span>
        </li>
      </ul>

      {s.status_note && <p className="mt-3 rounded-xl bg-warn-bg px-3 py-2 text-[13px] text-warn">{s.status_note}</p>}

      {events.length > 0 && (
        <>
          <Eyebrow className="mt-4">Latest updates</Eyebrow>
          <ol className="mt-2 space-y-1.5">
            {events.map((e) => (
              <li key={e.id} className="flex justify-between gap-3 text-[13px]">
                <span className="truncate">{e.description}</span>
                <span className="num shrink-0 text-muted">
                  {fmtDay(e.occurred_at, tz)} {fmtTime(e.occurred_at, tz)}
                </span>
              </li>
            ))}
          </ol>
        </>
      )}

      <ButtonLink href={`/shipments/${s.id}`} variant="primary" size="sm" className="mt-4 w-full justify-center">
        Open shipment <ArrowRight size={15} />
      </ButtonLink>
    </Panel>
  );
}

export default async function DispatchPage({ searchParams }: { searchParams: Promise<{ queue?: string; selected?: string }> }) {
  const sp = await searchParams;
  let queue: Shipment[];
  let counts;
  try {
    const page = await api.shipments({ view: "active", limit: 200 });
    counts = page.counts;
    queue = page.items.filter((s) => !["delivered", "cancelled"].includes(s.status));
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Operations / Dispatch" title="Dispatch" />
        <ApiErrorState error={e} />
      </>
    );
  }
  // Loads still on the road come first: those are the ones a reroute or reassignment can save.
  const moving = (s: Shipment) => ["picked_up", "in_transit", "out_for_delivery"].includes(s.status);
  const needDecision = queue
    .filter((s) => s.risk_level !== "low" || s.status === "booked" || s.status === "failed")
    .sort((a, b) => Number(moving(b)) - Number(moving(a)));
  const atRisk = queue.filter((s) => s.risk_level !== "low");
  const lists = { priority: needDecision, at_risk: atRisk, all: queue };
  const queueKey: QueueKey = QUEUES.find((q) => q.key === sp.queue)?.key ?? (needDecision.length ? "priority" : "all");
  const shownQueue = lists[queueKey];
  // The selected shipment (?selected=), else the first in this queue.
  const selected = shownQueue.find((s) => s.id === sp.selected) ?? queue.find((s) => s.id === sp.selected) ?? shownQueue[0];
  const map = await mapData(shownQueue, selected);
  const timeline = await api.dispatchTimeline(await getTimeZone()).catch(() => null);

  return (
    <>
      <Topbar
        breadcrumb="Operations / Dispatch"
        title="Dispatch"
        actions={
          <>
            <SearchBox />
            <ButtonLink href="/shipments/new" variant="primary">
              <Plus size={18} /> New shipment
            </ButtonLink>
          </>
        }
      />

      <div className="grid grid-cols-[360px_1fr_400px] gap-5">
        <section className="flex max-h-[calc(100dvh-220px)] flex-col">
          <div>
            <p className="text-[19px] font-medium">Dispatch queue</p>
            <p className="text-[13.5px] text-muted">
              {queue.length} loads · {needDecision.length} need a decision today
            </p>
          </div>
          <nav className="mt-4 flex flex-wrap gap-2 text-[14px]" aria-label="Queue">
            {QUEUES.map((q) => (
              <Link
                key={q.key}
                href={dispatchHref(q.key)}
                scroll={false}
                aria-current={queueKey === q.key ? "page" : undefined}
                className={clsx("flex items-center gap-2 rounded-full px-4 py-2", queueKey === q.key ? "bg-ink text-white" : "bg-panel hover:bg-panel-2")}
              >
                {queueKey === q.key && <Check size={15} />} {q.label}{" "}
                <span className={clsx("num", queueKey === q.key ? "text-white/60" : "text-muted")}>{lists[q.key].length}</span>
              </Link>
            ))}
          </nav>
          <div className="mt-4 -mr-2 space-y-3 overflow-y-auto pr-2 pb-2">
            {shownQueue.map((s) => (
              <QueueCard key={s.id} s={s} queue={queueKey} selected={s.id === selected?.id} />
            ))}
            {shownQueue.length === 0 && <p className="rounded-2xl bg-panel p-6 text-center text-[14px] text-muted">Nothing here.</p>}
          </div>
        </section>

        <section className="flex min-w-0 flex-col gap-5">
          <Panel className="relative h-[470px] overflow-hidden">
            <MapView className="absolute inset-0" points={map.points} lines={map.lines} padding={{ top: 80, bottom: 70, left: 60, right: 60 }} />
            <p className="absolute top-4 left-4 rounded-full bg-white px-3.5 py-2 text-[13.5px] shadow-card">
              First {Math.min(shownQueue.length, 8)} of this queue · <span className="num">{counts.in_transit}</span> on the road ·{" "}
              <span className="num">{counts.delayed}</span> delayed
            </p>
            <div className="absolute bottom-4 left-4 flex gap-4 rounded-full bg-white px-4 py-2 text-[13px] shadow-card">
              {selected && (
                <span className="flex items-center gap-1.5 font-medium text-brand">
                  <span className="h-1 w-4 rounded-full bg-brand" /> {selected.number}
                </span>
              )}
              <span className="flex items-center gap-1.5"><span className="h-1 w-4 rounded-full bg-[#a9a9b4]" /> On time</span>
              <span className="flex items-center gap-1.5"><span className="h-1 w-4 rounded-full bg-[#f2a19b]" /> Delayed</span>
            </div>
          </Panel>
          <Panel className="p-6">
            <p className="text-[18px] font-medium">Driver timeline</p>
            <p className="mb-4 text-[13.5px] text-muted">
              Today&apos;s loads per driver, from pickup to delivery · hover a bar for details
            </p>
            {timeline ? <DriverTimeline data={timeline} /> : <p className="text-[14px] text-muted">The timeline couldn&apos;t load. Refresh to try again.</p>}
          </Panel>
        </section>

        <aside className="flex min-w-0 flex-col gap-5">
          {selected ? (
            <SelectedShipment key={selected.id} id={selected.id} />
          ) : (
            <Panel className="p-6 text-center text-[14px] text-muted">Pick a load in the queue to see it here.</Panel>
          )}
          <AgentPanel />
        </aside>
      </div>
    </>
  );
}
