import clsx from "clsx";
import { ArrowRight, Fuel, Truck } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { MapView, type MapLine, type MapPoint } from "@/components/MapView";
import { Topbar } from "@/components/shell/Topbar";
import { Avatar, ButtonLink, Eyebrow, Panel, StatusPill } from "@/components/ui";
import { api, type Shipment, type VehiclePage } from "@/lib/api";
import { fmtDay, fmtTime, fmtWindow } from "@/lib/format";
import { alongPath, coord } from "@/lib/geo";
import { roadPaths } from "@/lib/routing";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Tracking" };

const FILTERS = [
  { key: "all", label: "All" },
  { key: "late", label: "Delayed" },
  { key: "risk", label: "At risk" },
] as const;

/** The time this request is rendered (server component: rendered once per request). */
const requestTime = () => Date.now();

/** Progress by schedule: share of the time between pickup and ETA that has passed. */
function progress(s: Shipment, now: number) {
  const start = new Date(s.pickup_window_start).getTime();
  const end = new Date(s.eta ?? s.delivery_window_end).getTime();
  if (end <= start) return 0.5;
  return Math.min(0.97, Math.max(0.03, (now - start) / (end - start)));
}

export default async function TrackingPage({ searchParams }: { searchParams: Promise<{ filter?: string; selected?: string; q?: string }> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  const filter = FILTERS.find((f) => f.key === sp.filter)?.key ?? "all";
  let moving: Shipment[];
  let vehicles: VehiclePage;
  try {
    const [page, v] = await Promise.all([api.shipments({ view: "in_transit", limit: 200 }), api.vehicles()]);
    moving = page.items;
    vehicles = v;
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Operations / Live tracking" title="Live tracking" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const q = (sp.q ?? "").toLowerCase();
  const list = moving.filter(
    (s) =>
      (filter === "all" || (filter === "late" ? s.delay_minutes > 0 : s.risk_level !== "low")) &&
      (!q || [s.number, s.driver_name, s.vehicle_label, s.origin_city, s.destination_city, s.customer_name].some((x) => x.toLowerCase().includes(q))),
  );
  const selected = list.find((s) => s.id === sp.selected) ?? list[0];
  const shown = list.slice(0, 40);
  const roads = await roadPaths(shown.map((s) => [coord(s.origin_city), coord(s.destination_city)]));
  const now = requestTime();
  const points: MapPoint[] = [];
  const lines: MapLine[] = [];
  let selectedLine: MapLine | null = null;
  shown.forEach((s, i) => {
    const road = roads[i]!;
    const late = s.delay_minutes > 0;
    const isSel = s.id === selected?.id;
    const line: MapLine = { coords: road, color: isSel ? "#5b3cf2" : late ? "#f2a19b" : "#a9a9b4", width: isSel ? 6 : 3, layer: "routes" };
    if (isSel) selectedLine = line;
    else lines.push(line);
    const [lng, lat] = alongPath(road, progress(s, now));
    points.push({ lng, lat, kind: isSel || late ? "alert" : "vehicle", layer: late ? "alerts" : "vehicles" });
  });
  if (selectedLine) lines.push(selectedLine);
  const vehicle = selected?.vehicle_id ? vehicles.items.find((v) => v.id === selected.vehicle_id) : undefined;
  const href = (p: Record<string, string | undefined>) => {
    const qs = new URLSearchParams(Object.entries({ filter, q: sp.q, ...p }).filter(([, v]) => v && v !== "all") as [string, string][]);
    return `/tracking${qs.size ? `?${qs}` : ""}`;
  };
  const counts = { all: moving.length, late: moving.filter((s) => s.delay_minutes > 0).length, risk: moving.filter((s) => s.risk_level !== "low").length };

  return (
    <>
      <Topbar
        breadcrumb="Operations / Live tracking"
        title="Live tracking"
        subtitle="Positions are estimated along each road route from the schedule until vehicle GPS is connected."
        actions={
          <form action="/tracking" className="hidden xl:block">
            {filter !== "all" && <input type="hidden" name="filter" value={filter} />}
            <input
              name="q"
              defaultValue={sp.q}
              placeholder="Search loads, drivers, trucks…"
              aria-label="Search loads"
              className="h-11 w-[300px] rounded-full bg-panel px-5 text-[14.5px] outline-none placeholder:text-faint focus:bg-white focus:ring-2 focus:ring-brand-200"
            />
          </form>
        }
      />
      <div className="grid grid-cols-[340px_1fr_340px] gap-5">
        <section className="flex max-h-[calc(100dvh-230px)] flex-col">
          <p className="text-[17px] font-medium">On the road</p>
          <p className="text-[13px] text-muted">{moving.length} loads moving</p>
          <nav className="mt-3 flex gap-2 text-[13.5px]" aria-label="Filter">
            {FILTERS.map((f) => (
              <Link key={f.key} href={href({ filter: f.key, selected: undefined })} scroll={false} className={clsx("rounded-full px-3.5 py-1.5", filter === f.key ? "bg-ink text-white" : "bg-panel hover:bg-panel-2")}>
                {f.label} <span className={filter === f.key ? "text-white/60" : "text-muted"}>{counts[f.key]}</span>
              </Link>
            ))}
          </nav>
          <div className="mt-3 -mr-2 space-y-2.5 overflow-y-auto pr-2 pb-2">
            {list.map((s) => {
              const pc = Math.round(progress(s, now) * 100);
              return (
                <Link
                  key={s.id}
                  href={href({ selected: s.id })}
                  scroll={false}
                  className={clsx("block rounded-2xl bg-white p-3.5 shadow-card transition hover:shadow-pop", s.id === selected?.id && "ring-2 ring-brand")}
                >
                  <div className="flex items-center gap-3">
                    <Avatar name={s.driver_name || s.number} size={34} />
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className="truncate font-medium">{s.driver_name || "No driver"}</p>
                      <p className="truncate text-[12.5px] text-muted">
                        {s.vehicle_label || "—"} · {s.number}
                      </p>
                    </div>
                    <span className={clsx("num text-[13px]", s.delay_minutes > 0 ? "text-bad" : "text-ok")}>{s.delay_minutes > 0 ? `+${s.delay_minutes} min` : "On plan"}</span>
                  </div>
                  <div className="mt-2.5 flex items-center justify-between text-[12.5px] text-muted">
                    <StatusPill {...s} />
                    <span className="truncate">
                      {s.origin_city} → {s.destination_city}
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 rounded-full bg-panel-2">
                    <div className={clsx("h-full rounded-full", s.delay_minutes > 0 ? "bg-bad" : "bg-brand")} style={{ width: `${pc}%` }} />
                  </div>
                </Link>
              );
            })}
            {list.length === 0 && <p className="rounded-2xl bg-panel p-6 text-center text-[14px] text-muted">No loads match.</p>}
          </div>
        </section>

        <Panel className="relative min-h-[640px] overflow-hidden">
          <MapView
            className="absolute inset-0"
            points={points}
            lines={lines}
            padding={60}
            layers={[
              { key: "routes", label: "Routes" },
              { key: "vehicles", label: "Vehicles" },
              { key: "alerts", label: "Delayed loads" },
              { key: "traffic", label: "Traffic", unavailable: "No live traffic source connected" },
            ]}
          />
          <div className="absolute bottom-4 left-4 flex gap-4 rounded-full bg-white px-4 py-2 text-[13px] shadow-card">
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-ink" /> On plan</span>
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[#f59e0b]" /> Delayed or selected</span>
            <span className="flex items-center gap-1.5 text-muted">First {shown.length} shown</span>
          </div>
        </Panel>

        <aside>
          {selected ? (
            <Panel className="p-5">
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white shadow-card">
                  <Truck size={20} />
                </span>
                <div className="min-w-0 leading-tight">
                  <p className="text-[17px] font-medium">{selected.vehicle_label || "No vehicle"}</p>
                  <p className="font-mono text-[12.5px] text-muted">{selected.number}</p>
                </div>
              </div>
              {selected.driver_id && (
                <Link href={`/drivers/${selected.driver_id}`} className="mt-4 flex items-center gap-3 rounded-2xl bg-white p-3 shadow-card hover:text-brand">
                  <Avatar name={selected.driver_name} size={32} />
                  <span className="font-medium">{selected.driver_name}</span>
                </Link>
              )}
              <div className="mt-4 grid grid-cols-2 gap-2">
                <div className="rounded-xl bg-white p-3 shadow-card">
                  <Eyebrow>ETA</Eyebrow>
                  <p className={clsx("num mt-1 text-[18px] font-medium", selected.delay_minutes > 0 && "text-bad")}>{fmtTime(selected.eta, tz)}</p>
                  <p className="text-[12px] text-muted">{selected.delay_minutes > 0 ? `+${selected.delay_minutes} min vs plan` : "on plan"}</p>
                </div>
                <div className="rounded-xl bg-white p-3 shadow-card">
                  <Eyebrow>Progress</Eyebrow>
                  <p className="num mt-1 text-[18px] font-medium">{Math.round(progress(selected, now) * 100)}%</p>
                  <p className="text-[12px] text-muted">by schedule</p>
                </div>
                <div className="rounded-xl bg-white p-3 shadow-card">
                  <Eyebrow>Fuel</Eyebrow>
                  <p className="num mt-1 flex items-center gap-1.5 text-[18px] font-medium">
                    <Fuel size={15} className="text-muted" /> {vehicle?.fuel_pct != null ? `${vehicle.fuel_pct}%` : "—"}
                  </p>
                  <p className="text-[12px] text-muted">last reported</p>
                </div>
                <div className="rounded-xl bg-white p-3 shadow-card">
                  <Eyebrow>Window</Eyebrow>
                  <p className="num mt-1 text-[14.5px] font-medium">{fmtWindow(selected.delivery_window_start, selected.delivery_window_end, tz)}</p>
                  <p className="text-[12px] text-muted">{fmtDay(selected.delivery_window_start, tz)}</p>
                </div>
              </div>
              <p className="mt-4 text-[14px]">
                {selected.origin_name} <ArrowRight size={13} className="inline" /> {selected.destination_name}
              </p>
              <p className="text-[13px] text-muted">
                {selected.customer_name}
                {selected.route_label ? ` · ${selected.route_label}` : ""}
                {selected.distance_mi ? ` · ${selected.distance_mi} mi` : ""}
              </p>
              {selected.events.length > 0 && (
                <p className="mt-3 rounded-xl bg-white px-3 py-2 text-[13px] text-ink-2">
                  Last update: {selected.events[selected.events.length - 1]!.description} · {fmtTime(selected.events[selected.events.length - 1]!.occurred_at, tz)}
                </p>
              )}
              <ButtonLink href={`/shipments/${selected.id}`} variant="primary" size="sm" className="mt-4 w-full justify-center">
                Open shipment <ArrowRight size={15} />
              </ButtonLink>
            </Panel>
          ) : (
            <Panel className="p-6 text-center text-[14px] text-muted">Nothing on the road.</Panel>
          )}
        </aside>
      </div>
    </>
  );
}
