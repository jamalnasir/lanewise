import clsx from "clsx";
import { Check, Search } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { MapView, type MapLine, type MapPoint } from "@/components/MapView";
import { Topbar } from "@/components/shell/Topbar";
import { LoadCard } from "@/components/tracking/LoadCard";
import { dayKey, DONE_COLOR, isAlert, isMoving, isWaiting, loadTone, scheduleProgress, TONE_COLOR } from "@/components/tracking/progress";
import { SelectedLoad } from "@/components/tracking/SelectedLoad";
import { ShareEtaLink } from "@/components/tracking/ShareEtaLink";
import { AgentOrb, Avatar, shipmentDriverPhoto, StatusPill } from "@/components/ui";
import { api, getMe, type Driver, type Shipment, type Suggestion, type TelematicsLive, type VehiclePage } from "@/lib/api";
import { fmtDay, fmtInt, fmtTime, fmtWindow } from "@/lib/format";
import { alongPath, coord } from "@/lib/geo";
import { roadPaths } from "@/lib/routing";
import { canOperate } from "@/lib/roles";
import { motion, isFresh, liveIndex } from "@/lib/telematics";
import { getTimeZone } from "@/lib/timezone";

export const metadata = { title: "Tracking" };

/** List tabs, as on the reference: every active load today, those on the road, and alerts. */
const TABS = [
  { key: "all", label: "All" },
  { key: "moving", label: "Moving" },
  { key: "alerts", label: "Alerts" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

/** Map chips: which loads are drawn. Completed = delivered today, grey at the destination. */
const MAP_FILTERS = [
  { key: "all", label: "All" },
  { key: "delayed", label: "Delayed" },
  { key: "risk", label: "At risk" },
  { key: "completed", label: "Completed" },
] as const;
type MapKey = (typeof MAP_FILTERS)[number]["key"];

const VIEWS = ["map", "split", "list"] as const;
type ViewKey = (typeof VIEWS)[number];

/** The old single `filter` param (before the tabs): late / risk. */
const LEGACY: Record<string, { tab: TabKey; map: MapKey }> = { late: { tab: "alerts", map: "delayed" }, risk: { tab: "alerts", map: "risk" } };

const MAP_ROUTES = 40;
const MAP_DONE = 120;
const PAGE = 200;
const SELECTED = "#5b3cf2";

/** The time this request is rendered (server component: rendered once per request). */
const requestTime = () => Date.now();

const chip = (on: boolean) =>
  clsx("flex h-[30px] shrink-0 items-center gap-2 rounded-full px-3 text-[12px] font-medium whitespace-nowrap", on ? "bg-ink text-white" : "border border-line bg-white text-ink-2 hover:border-line-strong hover:text-ink");
const chipCount = (on: boolean) => clsx("num rounded-full px-1 leading-4", on ? "bg-[#1e1e22] text-[#a1a1a8]" : "bg-panel-2 text-muted");

/** Every active load (booked, assigned, on the road, failed), a page at a time. */
async function activeLoads(): Promise<Shipment[]> {
  const first = await api.shipments({ view: "active", limit: PAGE });
  const out = [...first.items];
  for (let offset = PAGE; offset < Math.min(first.total, PAGE * 5); offset += PAGE) out.push(...(await api.shipments({ view: "active", limit: PAGE, offset })).items);
  return out;
}

const isDelayed = (s: Shipment) => s.delay_minutes > 0 || s.status === "failed";
const isRisk = (s: Shipment) => loadTone(s) === "risk";

export default async function TrackingPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; map?: string; filter?: string; selected?: string; q?: string; view?: string }>;
}) {
  const sp = await searchParams;
  const tz = await getTimeZone();
  const legacy = sp.filter ? LEGACY[sp.filter] : undefined;
  const tab: TabKey = TABS.find((t) => t.key === sp.tab)?.key ?? legacy?.tab ?? "all";
  const mapFilter: MapKey = MAP_FILTERS.find((m) => m.key === sp.map)?.key ?? legacy?.map ?? "all";
  const view: ViewKey = VIEWS.find((v) => v === sp.view) ?? "map";
  const now = requestTime();
  const today = dayKey(now, tz);

  let active: Shipment[];
  let delivered: Shipment[];
  let vehicles: VehiclePage["items"] = [];
  try {
    const [a, d, v] = await Promise.all([
      activeLoads(),
      api.shipments({ view: "delivered", sort: "eta", order: "desc", limit: PAGE }),
      // Vehicle details only for roles that see the fleet; the map works without them.
      api.vehicles().then((p) => p.items, () => [] as VehiclePage["items"]),
    ]);
    active = a;
    delivered = d.items;
    vehicles = v;
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Operations / Live tracking" title="Live tracking" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const [driversRes, openRes, meRes, liveRes] = await Promise.allSettled([
    api.drivers(),
    api.suggestions({ status: "open", limit: 100 }),
    getMe(),
    api.telematicsLive(),
  ]);
  const liveData: TelematicsLive | null = liveRes.status === "fulfilled" ? liveRes.value : null;
  const live = liveIndex(liveData);
  // A load's truck position: its GPS fix when fresh, otherwise estimated along the route.
  const gpsFor = (s: Shipment) => {
    const v = s.vehicle_id ? live.vehicles.get(s.vehicle_id) : undefined;
    return isMoving(s) && isFresh(v, now) ? v : undefined;
  };
  const canAct = meRes.status === "fulfilled" && canOperate(meRes.value.role);
  const drivers: Driver[] = driversRes.status === "fulfilled" ? driversRes.value.items : [];
  const open: Suggestion[] = openRes.status === "fulfilled" ? openRes.value.items : [];

  // Today's loads: on the road, failed, and booked/assigned ones whose pickup is today (or overdue).
  const todays = active.filter((s) => isMoving(s) || s.status === "failed" || (isWaiting(s) && dayKey(s.pickup_window_start, tz) <= today));
  const completedToday = delivered.filter((s) => s.eta && dayKey(s.eta, tz) === today);
  const watchedNumbers = new Set(todays.map((s) => s.number));
  const approvals = open.filter((x) => x.ref && watchedNumbers.has(x.ref));

  const q = (sp.q ?? "").toLowerCase();
  const found = (s: Shipment) =>
    !q || [s.number, s.driver_name, s.vehicle_label, s.origin_city, s.destination_city, s.customer_name, s.tracking_number].some((x) => x.toLowerCase().includes(q));
  const searched = todays.filter(found);
  const inTab = (s: Shipment, t: TabKey) => t === "all" || (t === "moving" ? isMoving(s) : isAlert(s));
  const tabCounts = Object.fromEntries(TABS.map((t) => [t.key, searched.filter((s) => inTab(s, t.key)).length])) as Record<TabKey, number>;
  // On the road first (highest risk, soonest ETA, as the API sorts), then pickups by time.
  const list = [...searched.filter((s) => inTab(s, tab) && !isWaiting(s)), ...searched.filter((s) => inTab(s, tab) && isWaiting(s)).sort((a, b) => a.pickup_window_start.localeCompare(b.pickup_window_start))];
  const done = completedToday.filter(found);

  const mapCounts: Record<MapKey, number> = { all: list.length, delayed: list.filter(isDelayed).length, risk: list.filter(isRisk).length, completed: done.length };
  const onMap = mapFilter === "delayed" ? list.filter(isDelayed) : mapFilter === "risk" ? list.filter(isRisk) : mapFilter === "completed" ? [] : list;

  let selected: Shipment | undefined;
  if (sp.selected && sp.selected !== "none") {
    selected = [...list, ...todays, ...completedToday].find((s) => s.id === sp.selected);
    if (!selected) selected = await api.shipment(sp.selected).catch(() => undefined);
  }
  if (!selected && sp.selected !== "none" && view !== "list") selected = onMap[0] ?? list[0];

  const href = (p: Record<string, string | undefined>) => {
    const merged: Record<string, string | undefined> = { tab, map: mapFilter, view, q: sp.q, selected: sp.selected, ...p };
    const qs = new URLSearchParams(
      Object.entries(merged).filter(([k, v]) => v && !(k === "tab" && v === "all") && !(k === "map" && v === "all") && !(k === "view" && v === "map")) as [string, string][],
    );
    return `/tracking${qs.size ? `?${qs}` : ""}`;
  };

  // Map: each shown load's road route and a marker at its estimated position (pickup for loads
  // not collected yet). Completed: grey markers at each destination.
  const shown = onMap.slice(0, MAP_ROUTES);
  if (selected && selected.status !== "delivered" && !shown.includes(selected)) shown.push(selected);
  const showMap = view !== "list";
  const roads = showMap ? await roadPaths(shown.map((s) => [coord(s.origin_city), coord(s.destination_city)])) : [];
  const points: MapPoint[] = [];
  const lines: MapLine[] = [];
  let selectedLine: MapLine | null = null;
  let selectedPoint: MapPoint | null = null;
  let gpsShown = 0;
  if (showMap && mapFilter === "completed") {
    for (const s of done.slice(0, MAP_DONE)) {
      if (s.id === selected?.id) continue;
      const [lng, lat] = coord(s.destination_city);
      points.push({ lng, lat, kind: "vehicle", tone: "muted", layer: "completed" });
    }
  }
  roads.forEach((road, i) => {
    const s = shown[i]!;
    const tone = loadTone(s);
    const waiting = isWaiting(s);
    const isSel = s.id === selected?.id;
    const fix = gpsFor(s);
    const [lng, lat] = fix ? [fix.lon, fix.lat] : alongPath(road, scheduleProgress(s, now));
    if (fix) gpsShown++;
    if (isSel) {
      selectedLine = { coords: road, color: SELECTED, width: 6, layer: "routes", dashed: waiting };
      selectedPoint = {
        lng,
        lat,
        kind: "vehicle",
        tone: "brand",
        callout: waiting
          ? { title: s.number, note: `Pickup ${fmtTime(s.pickup_window_start, tz)} · not picked up`, tone: "muted" }
          : fix
            ? { title: s.number, note: `GPS · ${motion(fix)}`, tone: tone === "late" ? "bad" : "muted" }
            : { title: s.number, note: s.status === "failed" ? "Exception · est. position" : s.delay_minutes > 0 ? `+${s.delay_minutes} min · est. position` : "Estimated position", tone: tone === "late" ? "bad" : "muted" },
      };
    } else if (waiting) {
      lines.push({ coords: road, color: TONE_COLOR[tone], width: 2, dashed: true, layer: "routes" });
      points.push({ lng, lat, kind: "dot", tone: tone === "late" ? "bad" : "dark", layer: "pickups" });
    } else {
      lines.push({ coords: road, color: TONE_COLOR[tone], width: tone === "ok" ? 2 : 3, layer: "routes" });
      points.push({ lng, lat, kind: "vehicle", tone: tone === "late" ? "bad" : tone === "risk" ? "warn" : "dark", layer: tone === "ok" ? "vehicles" : "alerts" });
    }
  });
  if (selected?.status === "delivered" && showMap) {
    const [lng, lat] = coord(selected.destination_city);
    selectedPoint = { lng, lat, kind: "vehicle", tone: "brand", callout: { title: selected.number, note: `Delivered ${fmtTime(selected.eta, tz)}`, tone: "muted" } };
  }
  if (selectedLine) lines.push(selectedLine);
  if (selectedPoint) points.push(selectedPoint);

  const vehicle = selected?.vehicle_id ? vehicles.find((v) => v.id === selected.vehicle_id) : undefined;
  const driver = selected?.driver_id ? drivers.find((d) => d.id === selected.driver_id) : undefined;
  const suggestion = selected ? open.find((x) => x.ref === selected.number) : undefined;
  const split = view === "split";
  const overlay = view === "map" && selected;

  const panel = selected && (
    <SelectedLoad
      s={selected}
      progress={scheduleProgress(selected, now)}
      vehicle={vehicle}
      driver={driver}
      gps={selected.vehicle_id ? live.vehicles.get(selected.vehicle_id) : undefined}
      hos={selected.driver_id ? live.drivers.get(selected.driver_id) : undefined}
      suggestion={suggestion}
      canAct={canAct}
      closeHref={href({ selected: "none" })}
      now={now}
      tz={tz}
    />
  );

  return (
    <>
      <Topbar
        breadcrumb="Operations / Live tracking"
        title="Live tracking"
        actions={
          <>
            <form action="/tracking" className="relative hidden xl:block" role="search">
              {tab !== "all" && <input type="hidden" name="tab" value={tab} />}
              {mapFilter !== "all" && <input type="hidden" name="map" value={mapFilter} />}
              {view !== "map" && <input type="hidden" name="view" value={view} />}
              <Search size={16} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
              <input
                name="q"
                defaultValue={sp.q}
                placeholder="Search loads, drivers, trucks…"
                aria-label="Search today's loads"
                className="h-10 w-[240px] rounded-full bg-panel pr-4 pl-10 text-[13px] outline-none placeholder:text-faint hover:bg-panel-2 focus:bg-white focus:ring-2 focus:ring-brand-200 2xl:w-[280px]"
              />
            </form>
            <nav aria-label="View" className="flex h-10 items-center rounded-full bg-panel p-1 text-[12px] font-medium">
              {VIEWS.map((v) => (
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
              className="flex h-10 items-center gap-2 rounded-full bg-brand-50 pr-4 pl-2 text-[12px] font-medium whitespace-nowrap hover:bg-brand-100"
              title="Open suggestions from the AI agents for today's loads"
            >
              <AgentOrb size={26} />
              <span className="num">Watching {fmtInt(todays.length)} loads</span>
              <span aria-hidden className="h-3 w-px bg-brand-200" />
              <span className="num text-brand-600">
                {approvals.length} approval{approvals.length === 1 ? "" : "s"}
              </span>
            </Link>
            <ShareEtaLink number={selected?.number} route={selected ? `${selected.origin_city} → ${selected.destination_city}` : undefined} url={selected?.share_url || undefined} />
          </>
        }
      />

      {view === "list" ? (
        <LoadTable list={list} now={now} tz={tz} href={href} tab={tab} counts={tabCounts} />
      ) : (
        <div className="flex flex-col gap-5 xl:h-[calc(100dvh-152px)] xl:min-h-[640px] xl:flex-row">
          {/* Today's loads */}
          <section className="flex min-h-0 shrink-0 flex-col gap-3 max-xl:max-h-[640px] xl:w-[312px]">
            <header className="flex flex-col gap-1">
              <h2 className="text-[15px] leading-5 font-medium">On the road</h2>
              <p
                className="truncate text-[12px] leading-4 text-muted"
                title={
                  liveData?.connected
                    ? "Trucks with a GPS fix from the last 30 minutes are shown where they are; the others are estimated along the road route from pickup time and ETA."
                    : "Positions are estimated along each road route from pickup time and ETA. Connect Samsara or Motive in Settings › Integrations for live GPS."
                }
              >
                {fmtInt(tabCounts.moving)} moving · {fmtInt(todays.length - tabCounts.moving)} other today ·{" "}
                {liveData?.connected ? `${fmtInt(todays.filter((s) => gpsFor(s)).length)} on live GPS` : "positions estimated"}
              </p>
            </header>
            <TabChips tab={tab} counts={tabCounts} href={href} />
            <ul className="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto px-1 pb-4 [scrollbar-width:none]">
              {list.map((s) => (
                <li key={s.id}>
                  <LoadCard s={s} href={href({ selected: s.id })} selected={s.id === selected?.id} progress={scheduleProgress(s, now)} tz={tz} now={now} />
                </li>
              ))}
              {list.length === 0 && <li className="rounded-[20px] bg-panel p-6 text-center text-[13px] text-muted">No loads match.</li>}
            </ul>
          </section>

          {/* Map; the selected load is docked over its right edge (Map) or beside it (Split) */}
          <div className="relative isolate min-h-[560px] min-w-0 flex-1 overflow-hidden rounded-3xl bg-panel">
            <MapView
              className="absolute inset-0"
              points={points}
              lines={lines}
              padding={{ top: 110, bottom: 60, left: 50, right: overlay ? 400 : 80 }}
              controlsVariant="square"
              controlsRight={overlay ? 372 : 16}
              layers={[
                { key: "routes", label: "Routes" },
                { key: "vehicles", label: "On plan loads" },
                { key: "alerts", label: "Delayed and at-risk loads" },
                { key: "pickups", label: "Waiting for pickup" },
                { key: "completed", label: "Delivered today" },
                { key: "traffic", label: "Traffic", unavailable: "No live traffic source connected" },
              ]}
            />
            <nav aria-label="Map filter" className="absolute top-4 left-4 flex flex-wrap gap-2" style={{ right: overlay ? 420 : 64 }}>
              {MAP_FILTERS.map((m) => {
                const on = mapFilter === m.key;
                return (
                  <Link key={m.key} href={href({ map: m.key })} scroll={false} aria-current={on ? "page" : undefined} className={clsx(chip(on), !on && "shadow-card")}>
                    {on && <Check size={12} />}
                    {m.label}
                    <span className={chipCount(on)}>{fmtInt(mapCounts[m.key])}</span>
                  </Link>
                );
              })}
            </nav>
            <ul
              className="absolute bottom-4 left-4 flex max-w-[calc(100%-32px)] items-center gap-4 overflow-x-auto rounded-[10px] bg-white px-3 py-2 text-[12px] font-medium text-ink-2 shadow-[0_4px_12px_-2px_rgba(10,15,31,0.06),0_1px_3px_rgba(10,15,31,0.04)] [scrollbar-width:none]"
              style={{ maxWidth: overlay ? "calc(100% - 404px)" : undefined }}
            >
              {mapFilter === "completed" ? (
                <li className="flex shrink-0 items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: DONE_COLOR }} /> Delivered today
                </li>
              ) : (
                <>
                  <li className="flex shrink-0 items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: TONE_COLOR.ok }} /> On plan</li>
                  <li className="flex shrink-0 items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: TONE_COLOR.risk }} /> At risk</li>
                  <li className="flex shrink-0 items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: TONE_COLOR.late }} /> Delayed</li>
                  <li className="flex shrink-0 items-center gap-2"><span className="w-4 border-t-2 border-dashed border-ink" /> Not picked up</li>
                </>
              )}
              {selected && <li className="flex shrink-0 items-center gap-2 text-brand"><span className="h-1 w-4 rounded-full bg-brand" /> Selected route</li>}
              <li className="shrink-0 font-normal text-muted">
                {gpsShown ? `${fmtInt(gpsShown)} on live GPS · others estimated from schedule` : "Positions estimated from schedule"}
              </li>
            </ul>
            {overlay && <div className="absolute top-4 right-4 bottom-4 z-[2] w-[340px] overflow-y-auto rounded-3xl [scrollbar-width:none]">{panel}</div>}
          </div>
          {split && selected && <div className="w-full shrink-0 overflow-y-auto rounded-3xl [scrollbar-width:none] xl:w-[340px]">{panel}</div>}
        </div>
      )}
    </>
  );
}

function TabChips({ tab, counts, href }: { tab: TabKey; counts: Record<TabKey, number>; href: (p: Record<string, string | undefined>) => string }) {
  return (
    <nav className="flex flex-wrap gap-2" aria-label="Loads">
      {TABS.map((t) => {
        const on = tab === t.key;
        return (
          <Link key={t.key} href={href({ tab: t.key, selected: undefined })} scroll={false} aria-current={on ? "page" : undefined} className={chip(on)}>
            {on && <Check size={12} />}
            {t.label}
            <span className={chipCount(on)}>{fmtInt(counts[t.key])}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/** List view: today's loads in one table. */
function LoadTable({
  list,
  now,
  tz,
  href,
  tab,
  counts,
}: {
  list: Shipment[];
  now: number;
  tz: string;
  href: (p: Record<string, string | undefined>) => string;
  tab: TabKey;
  counts: Record<TabKey, number>;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <header className="flex flex-col gap-1">
          <h2 className="text-[15px] leading-5 font-medium">Today&apos;s loads</h2>
          <p className="text-[12px] leading-4 text-muted">{list.length} loads · progress estimated from pickup time and ETA</p>
        </header>
        <TabChips tab={tab} counts={counts} href={href} />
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
              const late = isDelayed(s);
              const waiting = isWaiting(s);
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
                      <Avatar name={s.driver_name || s.number} size={28} src={shipmentDriverPhoto(s)} />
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
                    {waiting ? (
                      <span className="text-[12px] text-muted">
                        Not picked up
                        <span className="num block text-ink-2">Pickup {fmtTime(s.pickup_window_start, tz)}</span>
                      </span>
                    ) : (
                      <span className="flex items-center gap-2">
                        <span className="h-1.5 w-24 overflow-hidden rounded-full bg-panel-2">
                          <span className={clsx("block h-full rounded-full", late ? "bg-bad" : "bg-brand")} style={{ width: `${pc}%` }} />
                        </span>
                        <span className="num text-[12px] text-ink-2">{pc}%</span>
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span className="num font-medium">{fmtTime(s.eta, tz)}</span>
                    <p className={clsx("num text-[12px]", late ? "text-bad" : waiting ? "text-muted" : "text-ok")}>
                      {s.status === "failed" ? "Exception" : s.delay_minutes > 0 ? `+${s.delay_minutes} min` : waiting ? "Planned" : "On plan"}
                    </p>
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
