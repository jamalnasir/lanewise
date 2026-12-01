import Link from "next/link";

import { MapView, type MapLayer, type MapLine, type MapPoint } from "@/components/MapView";
import type { CompanyLocation, DashboardHome } from "@/lib/api";
import { CITY_COORDS, alongPath } from "@/lib/geo";
import { roadPaths } from "@/lib/routing";

const LAYERS: MapLayer[] = [
  { key: "routes", label: "Routes" },
  { key: "vehicles", label: "Loads on the road" },
  { key: "depots", label: "Depots" },
  { key: "exceptions", label: "Failed deliveries" },
];

/**
 * Every load on the road, at an estimated position (the share of the time between pickup and
 * ETA that has passed, along its road route), the company's depots and failed deliveries.
 * Cities missing from CITY_COORDS are left off rather than drawn somewhere made up.
 */
export async function NetworkMap({
  home,
  locations,
  featuredId,
}: {
  home: Pick<DashboardHome, "on_road" | "stopped">;
  locations: CompanyLocation[];
  featuredId?: string;
}) {
  const known = (city: string) => CITY_COORDS[city];
  const mapped = home.on_road.filter((l) => known(l.origin_city) && known(l.destination_city));
  const roads = await roadPaths(mapped.map((l) => [known(l.origin_city)!, known(l.destination_city)!]));
  const points: MapPoint[] = [];
  const lines: MapLine[] = [];
  mapped.forEach((l, i) => {
    const road = roads[i]!;
    const late = l.delay_minutes > 0;
    const featured = l.id === featuredId;
    lines.push({ coords: road, color: late ? "#d92d20" : featured ? "#5b3cf2" : "#0e0e12", width: featured ? 4 : 2.5, dashed: !late && !featured, layer: "routes" });
    const [lng, lat] = alongPath(road, l.progress);
    points.push({ lng, lat, kind: late || l.risk_level !== "low" ? "alert" : "vehicle", label: l.number, layer: "vehicles" });
  });
  for (const loc of locations) {
    const c = known(loc.city);
    if (c) points.push({ lng: c[0], lat: c[1], kind: "depot", label: loc.name, layer: "depots" });
  }
  for (const s of home.stopped) {
    const c = known(s.city);
    if (c) points.push({ lng: c[0], lat: c[1], kind: "dot", tone: "bad", label: s.number, layer: "exceptions" });
  }
  const unmapped = home.on_road.length - mapped.length;
  const empty = points.length === 0;

  return (
    <section className="relative col-span-12 min-h-[380px] overflow-hidden rounded-3xl bg-panel xl:col-span-4">
      {!empty && <MapView className="absolute inset-0" points={points} lines={lines} padding={{ top: 80, bottom: 80, left: 50, right: 70 }} layers={LAYERS} />}
      <Link
        href="/tracking"
        className="absolute top-4 left-4 z-10 flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-[12.5px] font-medium shadow-card hover:text-brand"
      >
        <span className="relative flex h-2 w-2">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-ok opacity-60" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-ok" />
        </span>
        Live network · {home.on_road.length} on road
      </Link>
      {empty ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 px-8 text-center">
          <p className="text-[14px] font-medium">Nothing on the road right now</p>
          <p className="text-[12px] text-muted">Loads appear here once they&apos;re picked up. Add depots in Settings → Company.</p>
        </div>
      ) : (
        <div className="absolute bottom-4 left-4 z-10 rounded-2xl bg-white/95 px-3 py-2 text-[11.5px] text-ink-2 shadow-card">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-ink" /> On plan
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#f59e0b]" /> Late or at risk
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-4 bg-bad" /> Late route
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-[3px] bg-ink" /> Depot
            </span>
            {home.stopped.length > 0 && (
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-bad" /> Failed delivery
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-muted">
            Positions estimated from pickup time and ETA
            {unmapped > 0 ? ` · ${unmapped} not mapped` : ""}
          </p>
        </div>
      )}
    </section>
  );
}
