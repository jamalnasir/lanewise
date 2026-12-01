import clsx from "clsx";
import { Check, Search } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { MapView, type MapLine, type MapPoint } from "@/components/MapView";
import { Topbar } from "@/components/shell/Topbar";
import { LoadCard } from "@/components/tracking/LoadCard";
import { loadTone, scheduleProgress, TONE_COLOR } from "@/components/tracking/progress";
import { SelectedLoad } from "@/components/tracking/SelectedLoad";
import { AgentOrb, Avatar, StatusPill } from "@/components/ui";
import { api, getMe, type Driver, type Shipment, type Suggestion, type VehiclePage } from "@/lib/api";
import { fmtDay, fmtInt, fmtTime, fmtWindow } from "@/lib/format";
import { alongPath, coord } from "@/lib/geo";
import { roadPaths } from "@/lib/routing";
import { canOperate } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Tracking" };

const FILTERS = [
  { key: "all", label: "All" },
  { key: "late", label: "Delayed" },
  { key: "risk", label: "At risk" },
] as const;
type FilterKey = (typeof FILTERS)[number]["key"];

const MAP_ROUTES = 40;
const SELECTED = "#5b3cf2";

/** The time this request is rendered (server component: rendered once per request). */
const requestTime = () => Date.now();

const chip = (on: boolean) =>
  clsx("flex h-[30px] shrink-0 items-center gap-2 rounded-full px-3 text-[12px] font-medium whitespace-nowrap", on ? "bg-ink text-white" : "border border-line bg-white text-ink-2 hover:border-line-strong hover:text-ink");
const chipCount = (on: boolean) => clsx("num rounded-full px-1 leading-4", on ? "bg-[#1e1e22] text-[#a1a1a8]" : "bg-panel-2 text-muted");

export default async function TrackingPage({ searchParams }: { searchParams: Promise<{ filter?: string; selected?: string; q?: string; view?: string }> }) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  const filter: FilterKey = FILTERS.find((f) => f.key === sp.filter)?.key ?? "all";
  const view = sp.view === "list" ? "list" : "map";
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
  const [driversRes, openRes, meRes] = await Promise.allSettled([api.drivers(), api.suggestions({ status: "open", limit: 100 }), getMe()]);
  const canAct = meRes.status === "fulfilled" && canOperate(meRes.value.role);
  const drivers: Driver[] = driversRes.status === "fulfilled" ? driversRes.value.items : [];
  const open: Suggestion[] = openRes.status === "fulfilled" ? openRes.value.items : [];
  const movingNumbers = new Set(moving.map((s) => s.number));
  const approvals = open.filter((x) => x.ref && movingNumbers.has(x.ref));

  const q = (sp.q ?? "").toLowerCase();
  const matches = (s: Shipment, f: FilterKey) => f === "all" || (f === "late" ? s.delay_minutes > 0 : s.risk_level !== "low");
  const list = moving.filter(
    (s) =>
      matches(s, filter) &&
      (!q || [s.number, s.driver_name, s.vehicle_label, s.origin_city, s.destination_city, s.customer_name, s.tracking_number].some((x) => x.toLowerCase().includes(q))),
  );
  const selected = sp.selected === "none" ? undefined : (list.find((s) => s.id === sp.selected) ?? (view === "map" ? list[0] : undefined));
  const now = requestTime();
  const counts: Record<FilterKey, number> = Object.fromEntries(FILTERS.map((f) => [f.key, moving.filter((s) => matches(s, f.key)).length])) as Record<FilterKey, number>;

  const href = (p: Record<string, string | undefined>) => {
    const qs = new URLSearchParams(Object.entries({ filter, q: sp.q, view, ...p }).filter(([k, v]) => v && !(k === "filter" && v === "all") && !(k === "view" && v === "map")) as [string, string][]);
    return `/tracking${qs.size ? `?${qs}` : ""}`;
  };

  // Map: each shown load's road route, and a marker at its estimated position along it.
  const shown = list.slice(0, MAP_ROUTES);
  if (selected && !shown.includes(selected)) shown.push(selected);
  const roads = view === "map" ? await roadPaths(shown.map((s) => [coord(s.origin_city), coord(s.destination_city)])) : [];
  const points: MapPoint[] = [];
  const lines: MapLine[] = [];
  let selectedLine: MapLine | null = null;
  let selectedPoint: MapPoint | null = null;
  roads.forEach((road, i) => {
    const s = shown[i]!;
    const tone = loadTone(s);
    const isSel = s.id === selected?.id;
    const [lng, lat] = alongPath(road, scheduleProgress(s, now));
    if (isSel) {
      selectedLine = { coords: road, color: SELECTED, width: 6, layer: "routes" };
      selectedPoint = {
        lng,
        lat,
        kind: "vehicle",
        tone: "brand",
        callout: { title: s.number, note: s.delay_minutes > 0 ? `+${s.delay_minutes} min · est. position` : "Estimated position", tone: s.delay_minutes > 0 ? "bad" : "muted" },
      };
    } else {
      lines.push({ coords: road, color: TONE_COLOR[tone], width: tone === "ok" ? 2 : 3, layer: "routes" });
      points.push({ lng, lat, kind: "vehicle", tone: tone === "late" ? "bad" : tone === "risk" ? "warn" : "dark", layer: tone === "ok" ? "vehicles" : "alerts" });
    }
  });
  if (selectedLine) lines.push(selectedLine);
  if (selectedPoint) points.push(selectedPoint);

  const vehicle = selected?.vehicle_id ? vehicles.items.find((v) => v.id === selected.vehicle_id) : undefined;
  const driver = selected?.driver_id ? drivers.find((d) => d.id === selected.driver_id) : undefined;
  const suggestion = selected ? open.find((x) => x.ref === selected.number) : undefined;

  return (
    <>
      <Topbar
        breadcrumb="Operations / Live tracking"
        title="Live tracking"
        actions={
          <>
            <form action="/tracking" className="relative hidden xl:block" role="search">
              {filter !== "all" && <input type="hidden" name="filter" value={filter} />}
              {view !== "map" && <input type="hidden" name="view" value={view} />}
              <Search size={16} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
              <input
                name="q"
                defaultValue={sp.q}
                placeholder="Search loads, drivers, trucks…"
                aria-label="Search moving loads"
                className="h-10 w-[280px] rounded-full bg-panel pr-4 pl-10 text-[13px] outline-none placeholder:text-faint hover:bg-panel-2 focus:bg-white focus:ring-2 focus:ring-brand-200"
              />
            </form>
            <nav aria-label="View" className="flex h-10 items-center rounded-full bg-panel p-1 text-[12px] font-medium">
              {(["map", "list"] as const).map((v) => (
                <Link
                  key={v}
                  href={href({ view: v, selected: v === "list" ? undefined : sp.selected })}
                  scroll={false}
                  aria-current={view === v ? "page" : undefined}
                  className={clsx("flex h-8 items-center rounded-full px-3 capitalize", view === v ? "bg-white shadow-card" : "text-muted hover:text-ink")}
                >
                  {v}
                </Link>
              ))}
            </nav>
            <Link
              href="/agents"
              className="flex h-10 items-center gap-2 rounded-full bg-brand-50 pr-4 pl-2 text-[12px] font-medium hover:bg-brand-100"
              title="Open suggestions from the AI agents for loads on the road"
            >
              <AgentOrb size={26} />
              <span className="num">Watching {fmtInt(moving.length)} loads</span>
              <span aria-hidden className="h-3 w-px bg-brand-200" />
              <span className="num text-brand-600">
                {approvals.length} approval{approvals.length === 1 ? "" : "s"}
              </span>
            </Link>
          </>
        }
      />

      {view === "list" ? (
        <LoadTable list={list} now={now} tz={tz} href={href} filter={filter} counts={counts} />
      ) : (
        <div className="flex flex-col gap-5 xl:h-[calc(100dvh-152px)] xl:min-h-[640px] xl:flex-row">
          {/* On the road */}
          <section className="flex min-h-0 shrink-0 flex-col gap-3 max-xl:max-h-[640px] xl:w-[312px]">
            <header className="flex flex-col gap-1">
              <h2 className="text-[15px] leading-5 font-medium">On the road</h2>
              <p className="truncate text-[12px] leading-4 text-muted" title="Positions are estimated along each road route from pickup time and ETA until vehicle GPS is connected.">
                {fmtInt(moving.length)} loads moving · positions estimated
              </p>
            </header>
            <FilterChips filter={filter} counts={counts} href={href} />
            <ul className="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto px-1 pb-4 [scrollbar-width:none]">
              {list.map((s) => (
                <li key={s.id}>
                  <LoadCard s={s} href={href({ selected: s.id })} selected={s.id === selected?.id} progress={scheduleProgress(s, now)} tz={tz} />
                </li>
              ))}
              {list.length === 0 && <li className="rounded-[20px] bg-panel p-6 text-center text-[13px] text-muted">No loads match.</li>}
            </ul>
          </section>

          {/* Map with the selected load docked on the right */}
          <div className="relative isolate min-h-[560px] min-w-0 flex-1 overflow-hidden rounded-3xl bg-panel">
            <MapView
              className="absolute inset-0"
              points={points}
              lines={lines}
              padding={{ top: 70, bottom: 60, left: 50, right: selected ? 400 : 80 }}
              controlsVariant="square"
              controlsRight={selected ? 372 : 16}
              layers={[
                { key: "routes", label: "Routes" },
                { key: "vehicles", label: "On plan loads" },
                { key: "alerts", label: "Delayed and at-risk loads" },
                { key: "traffic", label: "Traffic", unavailable: "No live traffic source connected" },
              ]}
            />
            <div className="pointer-events-none absolute top-4 left-4 flex flex-wrap gap-2" style={{ right: selected ? 420 : 64 }}>
              <span className={chip(true)} title="Routes drawn on the map">
                <Check size={12} /> On the map <span className={chipCount(true)}>{shown.length}</span>
              </span>
              <span className={clsx(chip(false), "shadow-card")}>
                On plan <span className={chipCount(false)}>{shown.filter((s) => loadTone(s) === "ok").length}</span>
              </span>
              <span className={clsx(chip(false), "shadow-card")}>
                At risk <span className={chipCount(false)}>{shown.filter((s) => loadTone(s) === "risk").length}</span>
              </span>
              <span className={clsx(chip(false), "shadow-card")}>
                Delayed <span className={chipCount(false)}>{shown.filter((s) => loadTone(s) === "late").length}</span>
              </span>
            </div>
            <ul className="absolute bottom-4 left-4 flex max-w-[calc(100%-32px)] items-center gap-4 overflow-x-auto rounded-[10px] bg-white px-3 py-2 text-[12px] font-medium text-ink-2 shadow-[0_4px_12px_-2px_rgba(10,15,31,0.06),0_1px_3px_rgba(10,15,31,0.04)] [scrollbar-width:none]" style={{ maxWidth: selected ? "calc(100% - 404px)" : undefined }}>
              <li className="flex shrink-0 items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: TONE_COLOR.ok }} /> On plan</li>
              <li className="flex shrink-0 items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: TONE_COLOR.risk }} /> At risk</li>
              <li className="flex shrink-0 items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: TONE_COLOR.late }} /> Delayed</li>
              {selected && <li className="flex shrink-0 items-center gap-2 text-brand"><span className="h-1 w-4 rounded-full bg-brand" /> Selected route</li>}
              <li className="shrink-0 font-normal text-muted">Positions estimated from schedule</li>
            </ul>
            {selected && (
              <div className="absolute top-4 right-4 bottom-4 z-[2] w-[340px] overflow-y-auto rounded-3xl [scrollbar-width:none]">
                <SelectedLoad s={selected} progress={scheduleProgress(selected, now)} vehicle={vehicle} driver={driver} suggestion={suggestion} canAct={canAct} closeHref={href({ selected: "none" })} now={now} tz={tz} />
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function FilterChips({ filter, counts, href }: { filter: FilterKey; counts: Record<FilterKey, number>; href: (p: Record<string, string | undefined>) => string }) {
  return (
    <nav className="flex flex-wrap gap-2" aria-label="Filter">
      {FILTERS.map((f) => {
        const on = filter === f.key;
        return (
          <Link key={f.key} href={href({ filter: f.key, selected: undefined })} scroll={false} aria-current={on ? "page" : undefined} className={chip(on)}>
            {on && <Check size={12} />}
            {f.label}
            <span className={chipCount(on)}>{counts[f.key]}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/** List view: every moving load in one table. */
function LoadTable({
  list,
  now,
  tz,
  href,
  filter,
  counts,
}: {
  list: Shipment[];
  now: number;
  tz: string;
  href: (p: Record<string, string | undefined>) => string;
  filter: FilterKey;
  counts: Record<FilterKey, number>;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <header className="flex flex-col gap-1">
          <h2 className="text-[15px] leading-5 font-medium">On the road</h2>
          <p className="text-[12px] leading-4 text-muted">{list.length} loads · progress estimated from pickup time and ETA</p>
        </header>
        <FilterChips filter={filter} counts={counts} href={href} />
      </div>
      <div className="overflow-x-auto rounded-3xl bg-white shadow-card">
        <table className="w-full min-w-[900px] text-[13px]">
          <thead>
            <tr className="bg-panel text-left">
              {["Load", "Driver · vehicle", "Route", "Status", "Progress", "ETA", "Delivery window"].map((h) => (
                <th key={h} className="eyebrow px-4 py-3 font-normal">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.map((s) => {
              const pc = Math.round(scheduleProgress(s, now) * 100);
              const late = s.delay_minutes > 0;
              return (
                <tr key={s.id} className="border-t border-line align-top hover:bg-panel/60">
                  <td className="px-4 py-3">
                    <Link href={href({ view: "map", selected: s.id })} className="num font-medium hover:text-brand">
                      {s.number}
                    </Link>
                    <p className="truncate text-[12px] text-muted">{s.customer_name}</p>
                  </td>
                  <td className="px-4 py-3">
                    <span className="flex items-center gap-2">
                      <Avatar name={s.driver_name || s.number} size={28} />
                      <span className="min-w-0 leading-tight">
                        <span className="block truncate font-medium">{s.driver_name || "No driver"}</span>
                        <span className="block truncate text-[12px] text-muted">{s.vehicle_label || "—"}</span>
                      </span>
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    {s.origin_city} → {s.destination_city}
                    {s.distance_mi ? <p className="num text-[12px] text-muted">{fmtInt(s.distance_mi)} mi</p> : null}
                  </td>
                  <td className="px-4 py-3">
                    <StatusPill {...s} />
                  </td>
                  <td className="px-4 py-3">
                    <span className="flex items-center gap-2">
                      <span className="h-1.5 w-24 overflow-hidden rounded-full bg-panel-2">
                        <span className={clsx("block h-full rounded-full", late ? "bg-bad" : "bg-brand")} style={{ width: `${pc}%` }} />
                      </span>
                      <span className="num text-[12px] text-ink-2">{pc}%</span>
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span className="num font-medium">{fmtTime(s.eta, tz)}</span>
                    <p className={clsx("num text-[12px]", late ? "text-bad" : "text-ok")}>{late ? `+${s.delay_minutes} min` : "On plan"}</p>
                  </td>
                  <td className="px-4 py-3">
                    <span className="num">{fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}</span>
                    <p className="text-[12px] text-muted">{fmtDay(s.delivery_window_start, tz)}</p>
                  </td>
                </tr>
              );
            })}
            {list.length === 0 && (
              <tr>
                <td colSpan={7} className="p-6 text-center text-muted">
                  No loads match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
