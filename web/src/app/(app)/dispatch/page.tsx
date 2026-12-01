import clsx from "clsx";
import { Check, Plus, SlidersHorizontal } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DriverTimeline } from "@/components/DriverTimeline";
import { MapView, type MapLine, type MapPoint } from "@/components/MapView";
import { SearchBox, Topbar } from "@/components/shell/Topbar";
import { AgentOrb, Avatar, ButtonLink, CompanyMark, Panel, RiskMeter, StatusPill } from "@/components/ui";
import { api, type Shipment } from "@/lib/api";
import { fmtInt, fmtTime } from "@/lib/format";
import { alongPath, coord } from "@/lib/geo";
import { roadPaths } from "@/lib/routing";
import { getTimeZone } from "@/lib/timezone";

import { AgentPanel } from "./AgentPanel";

export const metadata = { title: "Dispatch" };

async function QueueCard({ s, selected }: { s: Shipment; selected?: boolean }) {
  const tz = await getTimeZone();
  return (
    <article className={clsx("rounded-2xl bg-white p-4 shadow-card", selected && "ring-2 ring-brand")}>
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
          <span className="text-[13.5px] font-medium text-brand">Unassigned · 2 AI matches</span>
        )}
        <RiskMeter level={s.risk_level} />
      </div>
    </article>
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
  const first = shown[0];
  if (first) {
    // AI-proposed detour for the top at-risk load: from the truck, via an inland waypoint.
    const a = coord(first.origin_city);
    const b = coord(first.destination_city);
    const via: [number, number] = [(a[0] + b[0]) / 2 + 0.18, (a[1] + b[1]) / 2 - 0.08];
    const [detour] = await roadPaths([[alongPath(roads[0]!, 0.4), via, b]]);
    lines.push({ coords: detour!, color: "#5b3cf2", width: 3, dashed: true });
  }
  points.push({ lng: -122.2711, lat: 37.8044, kind: "depot" });
  return { points, lines };
}

export default async function DispatchPage() {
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
  const map = await mapData(needDecision.length ? needDecision : queue);
  const top = needDecision[0];
  const detourEta = top?.eta ? new Date(new Date(top.eta).getTime() - 31 * 60000).toISOString() : null;

  return (
    <>
      <Topbar
        breadcrumb="Operations / Dispatch"
        title="Dispatch"
        actions={
          <>
            <SearchBox />
            <span className="flex h-11 items-center gap-2.5 rounded-full bg-panel pr-4 pl-1.5 text-[14px]">
              <AgentOrb size={32} />
              <span className="font-medium">Monitoring {fmtInt(counts.all)}</span>
              <span className="text-brand">3 approvals</span>
            </span>
            <button className="h-11 rounded-full border border-line-strong px-5 text-[14.5px] font-medium hover:bg-panel">
              Auto-assign {queue.filter((s) => !s.driver_name).length}
            </button>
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
            <span className="flex h-10 w-10 items-center justify-center rounded-full border border-line-strong">
              <SlidersHorizontal size={16} />
            </span>
          </div>
          <div className="mt-4 flex gap-2 text-[14px]">
            <span className="flex items-center gap-2 rounded-full bg-ink px-4 py-2 text-white">
              <Check size={15} /> All <span className="num text-white/60">{queue.length}</span>
            </span>
            <Link href="/shipments?view=at_risk" className="rounded-full bg-panel px-4 py-2">
              At risk <span className="num text-muted">{counts.at_risk}</span>
            </Link>
            <span className="rounded-full bg-panel px-4 py-2">
              Priority <span className="num text-muted">{needDecision.length}</span>
            </span>
          </div>
          <div className="mt-4 -mr-2 space-y-3 overflow-y-auto pr-2 pb-2">
            {(needDecision.length ? needDecision : queue).map((s, i) => (
              <QueueCard key={s.id} s={s} selected={i === 0} />
            ))}
          </div>
        </section>

        <section className="flex min-w-0 flex-col gap-5">
          <Panel className="relative h-[470px] overflow-hidden">
            <MapView className="absolute inset-0" points={map.points} lines={map.lines} padding={{ top: 80, bottom: 90, left: 60, right: 320 }} />
            <div className="absolute top-4 left-4 flex gap-2 text-[13.5px]">
              <span className="flex items-center gap-1.5 rounded-full bg-ink px-3.5 py-2 text-white">
                <Check size={14} /> Vehicles <span className="num text-white/60">{counts.in_transit}</span>
              </span>
              <span className="rounded-full bg-white px-3.5 py-2 shadow-card">
                Delayed <span className="num text-muted">{counts.delayed}</span>
              </span>
              <span className="rounded-full bg-white px-3.5 py-2 shadow-card">
                At risk <span className="num text-muted">{counts.at_risk}</span>
              </span>
            </div>
            <div className="absolute bottom-4 left-4 flex gap-4 rounded-full bg-white px-4 py-2 text-[13px] shadow-card">
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-ink" /> On time</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-bad" /> Delayed</span>
              <span className="flex items-center gap-1.5 text-brand">••• AI proposed</span>
            </div>
            {top && (
              <div className="absolute right-16 bottom-4 w-[290px] rounded-2xl bg-white p-4 shadow-pop">
                <p className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.08em] text-brand">
                  <AgentOrb size={20} /> Route agent · <span className="font-mono normal-case">{top.number}</span>
                </p>
                <div className="mt-3 rounded-xl bg-panel p-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-[13.5px] font-medium">{top.route_label || "Current"} · current</p>
                      {top.delay_minutes > 0 && <p className="text-[12.5px] text-bad">+{top.delay_minutes} min</p>}
                    </div>
                    <span className="num text-[24px]">{fmtTime(top.eta, tz)}</span>
                  </div>
                </div>
                <div className="mt-2 rounded-xl bg-brand-50 p-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-[13.5px] font-medium">I-680 · proposed</p>
                      <p className="text-[12.5px] text-brand">−31 min</p>
                    </div>
                    <span className="num text-[24px] text-brand">{fmtTime(detourEta, tz)}</span>
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  <button className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full bg-ink text-[13.5px] font-medium text-white">
                    <Check size={15} /> Approve reroute
                  </button>
                  <button className="h-9 rounded-full border border-line-strong px-4 text-[13.5px] font-medium">Compare</button>
                </div>
              </div>
            )}
          </Panel>
          <Panel className="p-6">
            <p className="text-[18px] font-medium">Driver timeline</p>
            <p className="mb-4 text-[13.5px] text-muted">Today · 06:00 to 18:00 · AI suggestions are dashed</p>
            <DriverTimeline />
          </Panel>
        </section>

        <AgentPanel />
      </div>
    </>
  );
}
