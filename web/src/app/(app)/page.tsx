import { ChevronRight, Plus } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { DriverTimeline } from "@/components/DriverTimeline";
import { MapView, type MapLine, type MapPoint } from "@/components/MapView";
import { SearchBox, Topbar } from "@/components/shell/Topbar";
import { ButtonLink, Card, Eyebrow, Panel, Pill, StatusPill } from "@/components/ui";
import { api, getMe, type DashboardSummary, type Shipment } from "@/lib/api";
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
  return (
    <Panel className="col-span-12 p-7 xl:col-span-8">
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div>
          <Eyebrow>Most urgent · {s.risk_level} risk</Eyebrow>
          <div className="mt-3 flex items-center gap-3">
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
            <Eyebrow>ETA</Eyebrow>
            <p className={`num mt-1.5 text-[30px] tracking-[-0.02em] ${delay > 0 ? "text-bad" : ""}`}>{fmtTime(s.eta, tz)}</p>
            {delay > 0 && <p className="text-[13px] text-bad">+{delay} min vs plan</p>}
          </div>
        </div>
      </div>

      <div className="mt-8 grid grid-cols-4 gap-3">
        {[
          { k: "Driver", v: s.driver_name || "Unassigned", sub: s.vehicle_label || "—" },
          { k: "Route", v: s.route_label || "—", sub: s.distance_mi ? `${s.distance_mi} mi planned` : "—" },
          { k: "Load", v: `${s.pallets} pallets`, sub: `${fmtInt(s.weight_lb)} lb · ${s.commodity || "—"}` },
          { k: "Equipment", v: s.equipment || "—", sub: s.status_note || "—" },
        ].map((t) => (
          <Card key={t.k} className="px-4 py-3.5">
            <Eyebrow>{t.k}</Eyebrow>
            <p className="mt-1.5 truncate text-[15px] font-medium">{t.v}</p>
            <p className="truncate text-[13px] text-muted">{t.sub}</p>
          </Card>
        ))}
      </div>

      <div className="mt-6 flex gap-3">
        <ButtonLink href={`/shipments/${s.id}`} variant="primary" size="sm">
          Open shipment
        </ButtonLink>
        <ButtonLink href="/shipments?view=at_risk" size="sm">
          All at-risk shipments
        </ButtonLink>
      </div>
    </Panel>
  );
}

function TodayCard({ items }: { items: { label: string; count: number; note: string; href: string; tone?: "bad" | "warn" }[] }) {
  return (
    <section className="col-span-12 rounded-3xl bg-panel p-7 xl:col-span-4">
      <p className="text-[16px] font-medium">Needs you today</p>
      <ul className="mt-4 space-y-2">
        {items.map((i) => (
          <li key={i.label}>
            <Link href={i.href} className="flex items-center gap-3 rounded-xl bg-white px-4 py-3 text-[14.5px] hover:shadow-card">
              <span className={`num w-8 text-[20px] ${i.count && i.tone === "bad" ? "text-bad" : i.count && i.tone === "warn" ? "text-warn" : ""}`}>{i.count}</span>
              <span className="flex-1 leading-tight">
                <span className="block font-medium">{i.label}</span>
                <span className="text-[13px] text-muted">{i.note}</span>
              </span>
              <ChevronRight size={16} className="text-muted" />
            </Link>
          </li>
        ))}
      </ul>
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
  const [orders, returns] = await Promise.allSettled([
    api.orders({ status: "open", limit: 1 }),
    api.returns({ status: "requested", limit: 1 }),
  ]);
  const today = [
    { label: "At risk", count: c.at_risk, note: "May miss their delivery window", href: "/shipments?view=at_risk", tone: "warn" as const },
    { label: "Delayed", count: c.delayed, note: "Running behind plan", href: "/shipments?view=delayed", tone: "warn" as const },
    { label: "Exceptions", count: c.exceptions, note: "Failed or blocked deliveries", href: "/shipments?view=exceptions", tone: "bad" as const },
    { label: "Orders to ship", count: orders.status === "fulfilled" ? orders.value.counts.open : 0, note: "From your stores", href: "/orders" },
    { label: "Returns to review", count: returns.status === "fulfilled" ? returns.value.counts.requested : 0, note: "Requested by buyers", href: "/returns" },
  ];

  return (
    <>
      <Topbar
        breadcrumb={dateLine}
        title={`${greeting(tz)}, ${firstName}`}
        subtitle="Here's what needs your attention across today's operation."
        actions={
          <>
            <SearchBox />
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
        <Kpi label="At risk" value={fmtInt(c.at_risk)} note="May miss their window" />
        <Kpi label="Exceptions" value={fmtInt(c.exceptions)} note="Failed or blocked" chip={c.exceptions ? <Pill tone="bad">{c.exceptions} open</Pill> : undefined} />
      </div>

      <div className="grid grid-cols-12 gap-5">
        {featured ? (
          <FeaturedShipment s={featured} />
        ) : (
          <Panel className="col-span-8 flex items-center justify-center p-10 text-muted">No shipments at risk right now.</Panel>
        )}
        <TodayCard items={today} />

        <Panel className="col-span-12 overflow-hidden xl:col-span-4">
          <div className="relative h-full min-h-[280px]">
            <MapView className="absolute inset-0" points={net.points} lines={net.lines} padding={50} />
            <span className="absolute top-4 left-4 flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-[13.5px] font-medium shadow-card">
              Needs attention
              <span className="font-normal text-muted">positions estimated along each route</span>
            </span>
          </div>
        </Panel>
        <Panel className="col-span-12 p-7 xl:col-span-8">
          <div className="mb-4 flex items-start justify-between">
            <div>
              <p className="text-[18px] font-medium">Dispatch timeline</p>
              <p className="text-[13.5px] text-muted">Sample schedule · driver hours aren&apos;t connected yet</p>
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
