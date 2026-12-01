import { ChevronRight, Plus, Route, Send, Users } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DriverTimeline } from "@/components/DriverTimeline";
import { MapView, type MapLine, type MapPoint } from "@/components/MapView";
import { SearchBox, Topbar } from "@/components/shell/Topbar";
import { AgentLabel, AgentOrb, ButtonLink, Card, Eyebrow, Panel, Pill, StatusPill } from "@/components/ui";
import { api, getMe, type DashboardSummary, type Shipment } from "@/lib/api";
import { operationsBrief } from "@/lib/demo";
import { fmtDateWith, fmtInt, fmtTime, fmtWindow, greeting } from "@/lib/format";
import { alongPath, coord } from "@/lib/geo";
import { roadPaths } from "@/lib/routing";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Overview" };

function Kpi({ label, value, note, chip }: { label: string; value: string; note: string; chip?: React.ReactNode }) {
  return (
    <div className="min-w-0 flex-1 border-l border-line pl-6 first:border-l-0 first:pl-0">
      <Eyebrow>{label}</Eyebrow>
      <div className="mt-2 flex items-center gap-2.5">
        <span className="num text-[38px] leading-none font-normal tracking-[-0.03em]">{value}</span>
        {chip}
      </div>
      <p className="mt-2.5 truncate text-[13.5px] text-muted">{note}</p>
    </div>
  );
}

async function FeaturedShipment({ s }: { s: Shipment }) {
  const tz = await getTimeZone();
  const delay = s.delay_minutes || 0;
  const detour = Math.max(delay - 31, -31);
  const eta = s.eta ? new Date(s.eta) : null;
  const detourEta = eta ? new Date(eta.getTime() - 31 * 60000) : null;
  const inside = detourEta ? detourEta <= new Date(s.delivery_window_end) : false;
  const stops = [s.origin_city, "Checkpoint", "Now", s.destination_city];
  return (
    <Panel className="col-span-12 p-7 xl:col-span-8">
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div>
          <AgentLabel>Route agent flagged · needs review</AgentLabel>
          <div className="mt-4 flex items-center gap-3">
            <h2 className="text-[26px] font-normal tracking-[-0.02em]">
              {s.origin_city} → {s.destination_city}
            </h2>
            <StatusPill {...s} />
          </div>
          <p className="mt-1 text-[14px] text-muted">
            <span className="font-mono">{s.number}</span> · {s.customer_name} · {s.pallets} pallets
          </p>
        </div>
        <div className="flex gap-9 text-right">
          <div>
            <Eyebrow>Window</Eyebrow>
            <p className="num mt-1.5 text-[30px] tracking-[-0.02em]">{fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}</p>
          </div>
          <div>
            <Eyebrow>ETA now</Eyebrow>
            <p className="num mt-1.5 text-[30px] tracking-[-0.02em] text-bad">{fmtTime(s.eta, tz)}</p>
            {delay > 0 && <p className="text-[13px] text-bad">+{delay} min vs plan</p>}
          </div>
          <div>
            <Eyebrow>With detour</Eyebrow>
            <p className="num mt-1.5 text-[30px] tracking-[-0.02em] text-brand">{detourEta ? fmtTime(detourEta.toISOString(), tz) : "—"}</p>
            <p className="text-[13px] text-brand">{inside ? "inside window" : `${detour} min`}</p>
          </div>
        </div>
      </div>

      <div className="mt-8 grid grid-cols-4 gap-3">
        {[
          { k: "Driver", v: s.driver_name || "Unassigned", sub: s.vehicle_label || "—" },
          { k: "Route", v: s.route_label || "—", sub: `${s.distance_mi} mi planned` },
          { k: "Load", v: `${s.pallets} pallets`, sub: `${fmtInt(s.weight_lb)} lb · ${s.commodity}` },
          { k: "Equipment", v: s.equipment || "—", sub: s.equipment.startsWith("Reefer") ? "Set 34°F · 34.1°F" : "No temp control" },
        ].map((t) => (
          <Card key={t.k} className="px-4 py-3.5">
            <Eyebrow>{t.k}</Eyebrow>
            <p className="mt-1.5 truncate text-[15px] font-medium">{t.v}</p>
            <p className="truncate text-[13px] text-muted">{t.sub}</p>
          </Card>
        ))}
      </div>

      <div className="relative mt-10 px-2">
        <div className="absolute top-[9px] right-2 left-2 h-[3px] rounded-full bg-line-strong" />
        <div className="absolute top-[9px] left-2 h-[3px] w-[52%] rounded-full bg-ink" />
        <div className="absolute top-[9px] left-[56%] h-[3px] w-[18%] rounded-full bg-bad" />
        <svg className="absolute -top-7 left-[50%] h-10 w-[30%] overflow-visible" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden>
          <path d="M2 30 C 25 -6, 75 -6, 98 30" fill="none" stroke="#5b3cf2" strokeWidth="1.6" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="absolute -top-12 left-[58%] flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-[13px] font-medium shadow-card">
          <AgentOrb size={18} /> I-680 detour <span className="text-brand">−31 min</span>
        </span>
        <div className="relative flex justify-between">
          {stops.map((stop, i) => (
            <div key={stop} className="flex flex-col items-center gap-2" style={{ width: 120 }}>
              {stop === "Now" ? (
                <span className="flex h-8 w-8 -translate-y-1.5 items-center justify-center rounded-full bg-ink text-white ring-4 ring-white">
                  <Send size={14} />
                </span>
              ) : (
                <span className={`h-[18px] w-[18px] rounded-full border-[3px] ${i === stops.length - 1 ? "border-ink bg-white" : "border-ink bg-ink"}`} />
              )}
              <span className="text-center text-[13.5px] font-medium">{stop === "Now" ? (s.route_label || "En route") : stop}</span>
              <span className={`num text-[12.5px] ${i === stops.length - 1 ? "text-bad" : "text-muted"}`}>
                {i === 0 ? fmtTime(s.pickup_window_start, tz) : i === stops.length - 1 ? `ETA ${fmtTime(s.eta, tz)}` : stop === "Now" ? "−24% speed" : fmtTime(new Date(new Date(s.pickup_window_start).getTime() + 3600000).toISOString(), tz)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </Panel>
  );
}

function OperationsBrief({ atRisk }: { atRisk: number }) {
  const b = operationsBrief;
  const icons = { route: Route, users: Users, send: Send };
  return (
    <section className="ai-surface col-span-12 rounded-3xl p-7 xl:col-span-4">
      <div className="flex items-center gap-3">
        <AgentOrb size={30} />
        <div>
          <p className="text-[16px] font-medium">Operations brief</p>
          <p className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-brand">
            {b.agents} agents · {b.confidence}% confidence · {b.updated}
          </p>
        </div>
      </div>
      <p className="mt-5 text-[21px] leading-[1.3] tracking-[-0.01em]">
        {atRisk} shipments may miss their delivery windows. The rest of the network is on plan.
      </p>
      <Eyebrow className="mt-6">Why · contributing causes</Eyebrow>
      <ul className="mt-2.5 space-y-2">
        {b.causes.map((c) => (
          <li key={c.label} className="grid grid-cols-[28px_1fr_70px] items-center gap-2 text-[14px]">
            <span className="num text-muted">{String(c.n).padStart(2, "0")}</span>
            <span>{c.label}</span>
            <span className="h-[3px] rounded-full bg-brand/15">
              <span className="block h-full rounded-full bg-brand" style={{ width: `${c.weight * 100}%` }} />
            </span>
          </li>
        ))}
      </ul>
      <Eyebrow className="mt-6">Proposed · needs your approval</Eyebrow>
      <div className="mt-2.5 space-y-2">
        {b.proposals.map((p) => {
          const Icon = icons[p.icon as keyof typeof icons];
          return (
            <Link key={p.label} href="/dispatch" className="flex items-center gap-3 rounded-xl bg-white px-3.5 py-2.5 text-[14px] hover:shadow-card">
              <Icon size={16} className="text-brand" />
              <span className="font-medium">{p.label}</span>
              <span className="text-muted">{p.detail}</span>
              <ChevronRight size={16} className="ml-auto text-muted" />
            </Link>
          );
        })}
      </div>
      <div className="mt-5 flex items-center gap-4">
        <ButtonLink href="/dispatch" variant="primary" size="sm">
          Review recommendations
        </ButtonLink>
        <Link href="/dispatch" className="text-[14px] text-ink-2 hover:text-ink">
          View AI activity
        </Link>
      </div>
    </section>
  );
}

async function networkMap(items: Shipment[]): Promise<{ points: MapPoint[]; lines: MapLine[] }> {
  const points: MapPoint[] = [];
  const lines: MapLine[] = [];
  const roads = await roadPaths(items.map((s) => [coord(s.origin_city), coord(s.destination_city)]));
  items.forEach((s, i) => {
    const road = roads[i]!;
    const late = s.delay_minutes > 0;
    lines.push({ coords: road, color: late ? "#d92d20" : i === 0 ? "#5b3cf2" : "#0e0e12", width: 3, dashed: i === 0 && !late });
    const [lng, lat] = alongPath(road, 0.45);
    points.push({ lng, lat, kind: i === 0 ? "alert" : "vehicle" });
  });
  points.push({ lng: -122.2711, lat: 37.8044, kind: "depot" });
  return { points, lines };
}

export default async function OverviewPage() {
  const tz = await getTimeZone();
  const me = await getMe();
  const firstName = me.user.name.split(" ")[0];
  let data: DashboardSummary;
  try {
    data = await api.dashboard();
  } catch (e) {
    return (
      <>
        <Topbar title={`${greeting(tz)}, ${firstName}`} />
        <ApiErrorState error={e} />
      </>
    );
  }
  const c = data.counts;
  const active = c.all - c.delivered;
  // Feature a load that is still moving: a reroute can help it, unlike a failed delivery.
  const moving = ["picked_up", "in_transit", "out_for_delivery"];
  const featured = data.needs_attention.find((s) => moving.includes(s.status)) ?? data.needs_attention[0];
  const now = new Date();
  const dateLine = fmtDateWith(now, tz, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).replace(
    " at ",
    " · ",
  );
  const net = await networkMap(data.needs_attention);

  return (
    <>
      <Topbar
        breadcrumb={dateLine}
        title={`${greeting(tz)}, ${firstName}`}
        subtitle="Here's what needs your attention across today's operation."
        actions={
          <>
            <SearchBox />
            <Link href="/dispatch" className="flex h-11 items-center gap-2.5 rounded-full bg-panel pr-4 pl-1.5 text-[14px]">
              <AgentOrb size={32} />
              <span className="font-medium">Monitoring {fmtInt(c.all)}</span>
              <span className="text-brand">3 approvals</span>
            </Link>
            <ButtonLink href="/shipments/new" variant="primary">
              <Plus size={18} /> New shipment
            </ButtonLink>
          </>
        }
      />

      <div className="mb-8 flex gap-6">
        <Kpi label="Active shipments" value={fmtInt(active)} note="Booked through out for delivery" />
        <Kpi label="In transit" value={fmtInt(c.in_transit)} note={`${active ? Math.round((c.in_transit / active) * 100) : 0}% of active`} />
        <Kpi label="Delivered" value={fmtInt(c.delivered)} note="Completed shipments" />
        <Kpi label="Delayed" value={fmtInt(c.delayed)} note="Running behind plan" />
        <Kpi label="At risk" value={fmtInt(c.at_risk)} note="May miss their window" chip={<Pill tone="brandSolid">AI watching</Pill>} />
        <Kpi label="Exceptions" value={fmtInt(c.exceptions)} note="Failed or blocked" chip={c.exceptions ? <Pill tone="bad">{c.exceptions} open</Pill> : undefined} />
      </div>

      <div className="grid grid-cols-12 gap-5">
        {featured ? (
          <FeaturedShipment s={featured} />
        ) : (
          <Panel className="col-span-8 flex items-center justify-center p-10 text-muted">No shipments at risk right now.</Panel>
        )}
        <OperationsBrief atRisk={c.at_risk} />

        <Panel className="col-span-12 overflow-hidden xl:col-span-4">
          <div className="relative h-full min-h-[280px]">
            <MapView className="absolute inset-0" points={net.points} lines={net.lines} padding={50} />
            <span className="absolute top-4 left-4 flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-[13.5px] font-medium shadow-card">
              <span className="h-2 w-2 rounded-full bg-ok" /> Live network
              <span className="font-normal text-muted">{c.in_transit} on road</span>
            </span>
          </div>
        </Panel>
        <Panel className="col-span-12 p-7 xl:col-span-8">
          <div className="mb-4 flex items-start justify-between">
            <div>
              <p className="text-[18px] font-medium">Dispatch timeline</p>
              <p className="text-[13.5px] text-muted">3 of {c.in_transit} drivers · AI suggestions are dashed</p>
            </div>
            <Link href="/dispatch" className="text-[14px] font-medium text-brand">
              Open dispatch →
            </Link>
          </div>
          <DriverTimeline />
        </Panel>
      </div>
    </>
  );
}
