import Link from "next/link";

import { MapView, type MapLine, type MapPoint } from "@/components/MapView";
import { loadTone, scheduleProgress, TONE_COLOR } from "@/components/tracking/progress";
import type { Shipment } from "@/lib/api";
import { alongPath, CITY_COORDS } from "@/lib/geo";
import { roadPaths } from "@/lib/routing";

const MAX_ROUTES = 60;

/**
 * The filtered shipments on the map: each lane on real roads, coloured by status, with the
 * load at its estimated position (by schedule; there's no live GPS). Booked loads sit at their
 * origin and delivered ones at their destination. Loads in cities we can't place are counted.
 */
export async function ShipmentsMap({ items, now }: { items: Shipment[]; now: number }) {
  const placeable = items.filter((s) => CITY_COORDS[s.origin_city] && CITY_COORDS[s.destination_city]);
  const shown = placeable.slice(0, MAX_ROUTES);
  const roads = await roadPaths(shown.map((s) => [CITY_COORDS[s.origin_city]!, CITY_COORDS[s.destination_city]!]));
  const lines: MapLine[] = [];
  const points: MapPoint[] = [];
  shown.forEach((s, i) => {
    const road = roads[i] ?? [CITY_COORDS[s.origin_city]!, CITY_COORDS[s.destination_city]!];
    const tone = s.status === "failed" ? "late" : loadTone(s);
    const moving = ["picked_up", "in_transit", "out_for_delivery"].includes(s.status);
    const t = s.status === "delivered" ? 1 : moving ? scheduleProgress(s, now) : 0;
    lines.push({ coords: road, color: s.status === "delivered" ? "#c8c8cf" : TONE_COLOR[tone], width: moving ? 3 : 2, dashed: !moving && s.status !== "delivered" });
    const [lng, lat] = alongPath(road, t);
    points.push({ lng, lat, kind: s.status === "failed" ? "alert" : moving ? "vehicle" : "dot", tone: tone === "late" ? "bad" : tone === "risk" ? "warn" : "dark" });
  });
  const hidden = items.length - shown.length;

  return (
    <div className="relative h-[calc(100dvh-300px)] min-h-[480px] overflow-hidden rounded-2xl border border-line">
      <MapView className="absolute inset-0" points={points} lines={lines} padding={60} />
      <div className="absolute bottom-4 left-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-white px-3.5 py-2 text-[12px] shadow-card">
        {[
          ["#0e0e12", "On plan"],
          ["#f59e0b", "At risk"],
          ["#e5484d", "Late or failed"],
          ["#c8c8cf", "Delivered"],
        ].map(([c, l]) => (
          <span key={l} className="flex items-center gap-1.5">
            <span className="h-1 w-4 rounded-full" style={{ background: c }} /> {l}
          </span>
        ))}
        <span className="text-muted">Dashed: not picked up yet · positions estimated from the schedule</span>
      </div>
      <p className="absolute top-4 left-4 rounded-full bg-white px-3 py-1.5 text-[12px] shadow-card">
        <span className="num font-medium">{shown.length}</span> on the map
        {hidden > 0 && <span className="text-muted"> · {hidden} more not shown (narrow the filters or use the list)</span>}
      </p>
      <Link href="/tracking" className="absolute top-4 right-16 rounded-full bg-white px-3 py-1.5 text-[12px] font-medium text-brand shadow-card hover:underline">
        Live tracking →
      </Link>
    </div>
  );
}
