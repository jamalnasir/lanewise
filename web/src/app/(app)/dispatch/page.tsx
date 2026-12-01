import clsx from "clsx";
import { Check, Plus } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DriverTimeline } from "@/components/DriverTimeline";
import { MapView, type MapLine, type MapPoint } from "@/components/MapView";
import { SearchBox, Topbar } from "@/components/shell/Topbar";
import { Avatar, ButtonLink, CompanyMark, Panel, RiskMeter, StatusPill } from "@/components/ui";
import { api, type Shipment } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import { alongPath, coord } from "@/lib/geo";
import { roadPaths } from "@/lib/routing";
import { getTimeZone } from "@/lib/timezone";

import { AgentPanel } from "./AgentPanel";

export const metadata = { title: "Dispatch" };

async function QueueCard({ s }: { s: Shipment }) {
  const tz = await getTimeZone();
  return (
    <Link href={`/shipments/${s.id}`} className="block rounded-2xl bg-white p-4 shadow-card transition hover:-translate-y-px hover:shadow-pop">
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

async function mapData(items: Shipment[]): Promise<{ points: MapPoint[]; lines: MapLine[] }> {
  const points: MapPoint[] = [];
  const lines: MapLine[] = [];
  const shown = items.slice(0, 8);
  const roads = await roadPaths(shown.map((s) => [coord(s.origin_city), coord(s.destination_city)]));
  shown.forEach((s, i) => {
    const road = roads[i]!;
    const late = s.delay_minutes > 0 || s.status === "failed";
    lines.push({ coords: road, color: late ? "#d92d20" : "#0e0e12", width: 3 });
    const [lng, lat] = alongPath(road, 0.4 + (i % 3) * 0.15);
    points.push({ lng, lat, kind: i === 0 ? "alert" : "vehicle" });
  });
  points.push({ lng: -122.2711, lat: 37.8044, kind: "depot" });
  return { points, lines };
}

const QUEUES = [
  { key: "priority", label: "Needs a decision" },
  { key: "at_risk", label: "At risk" },
  { key: "all", label: "All" },
] as const;

export default async function DispatchPage({ searchParams }: { searchParams: Promise<{ queue?: string }> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  let queue: Shipment[];
  let counts;
  try {
    const page = await api.shipments({ view: "all", limit: 60 });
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
  const queueKey = (QUEUES.find((q) => q.key === sp.queue)?.key ?? (needDecision.length ? "priority" : "all")) as keyof typeof lists;
  const shownQueue = lists[queueKey];
  const map = await mapData(shownQueue);
  const top = needDecision[0];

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
          <div className="flex items-start justify-between">
            <div>
              <p className="text-[19px] font-medium">Dispatch queue</p>
              <p className="text-[13.5px] text-muted">
                {queue.length} loads · {needDecision.length} need a decision today
              </p>
            </div>
          </div>
          <nav className="mt-4 flex flex-wrap gap-2 text-[14px]" aria-label="Queue">
            {QUEUES.map((q) => (
              <Link
                key={q.key}
                href={`/dispatch?queue=${q.key}`}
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
              <QueueCard key={s.id} s={s} />
            ))}
            {shownQueue.length === 0 && <p className="rounded-2xl bg-panel p-6 text-center text-[14px] text-muted">Nothing here.</p>}
          </div>
        </section>

        <section className="flex min-w-0 flex-col gap-5">
          <Panel className="relative h-[470px] overflow-hidden">
            <MapView className="absolute inset-0" points={map.points} lines={map.lines} padding={{ top: 80, bottom: 90, left: 60, right: 320 }} />
            <p className="absolute top-4 left-4 rounded-full bg-white px-3.5 py-2 text-[13.5px] shadow-card">
              First {Math.min(shownQueue.length, 8)} of this queue · <span className="num">{counts.in_transit}</span> on the road ·{" "}
              <span className="num">{counts.delayed}</span> delayed
            </p>
            <div className="absolute bottom-4 left-4 flex gap-4 rounded-full bg-white px-4 py-2 text-[13px] shadow-card">
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-ink" /> On time</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-bad" /> Delayed</span>
            </div>
            {top && (
              <Link
                href={`/shipments/${top.id}`}
                className="absolute right-16 bottom-4 w-[290px] rounded-2xl bg-white p-4 shadow-pop transition hover:-translate-y-px"
              >
                <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-muted">
                  Most urgent · <span className="font-mono normal-case text-ink">{top.number}</span>
                </p>
                <p className="mt-2 text-[14.5px] font-medium">
                  {top.origin_city} → {top.destination_city}
                </p>
                <div className="mt-3 flex items-center justify-between rounded-xl bg-panel p-3">
                  <div>
                    <p className="text-[13.5px] font-medium">{top.route_label || "ETA"}</p>
                    {top.delay_minutes > 0 && <p className="text-[12.5px] text-bad">+{top.delay_minutes} min late</p>}
                  </div>
                  <span className="num text-[24px]">{fmtTime(top.eta, tz)}</span>
                </div>
                <p className="mt-3 text-[13px] font-medium text-brand">Open shipment →</p>
              </Link>
            )}
          </Panel>
          <Panel className="p-6">
            <p className="text-[18px] font-medium">Driver timeline</p>
            <p className="mb-4 text-[13.5px] text-muted">Sample schedule · driver hours aren&apos;t connected yet</p>
            <DriverTimeline />
          </Panel>
        </section>

        <AgentPanel />
      </div>
    </>
  );
}
