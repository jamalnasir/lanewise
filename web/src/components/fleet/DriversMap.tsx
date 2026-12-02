import Link from "next/link";

import { MapView, type MapLine, type MapPoint } from "@/components/MapView";
import { TONE_COLOR } from "@/components/tracking/progress";
import type { Driver, VehicleLive } from "@/lib/api";
import { DRIVER_STATUS } from "@/lib/fleet";
import { alongPath, CITY_COORDS } from "@/lib/geo";
import { roadPaths } from "@/lib/routing";
import { isFresh, motion } from "@/lib/telematics";

/** "Oakland DC" / "Stockton Cross-dock" → the city we can place. */
function placeOf(home: string): [number, number] | null {
  if (!home) return null;
  const city = Object.keys(CITY_COORDS).find((c) => home.toLowerCase().includes(c.toLowerCase()));
  return city ? CITY_COORDS[city]! : null;
}

/**
 * The drivers on the map: where their truck's GPS last put it (Samsara or Motive, within 30
 * minutes); otherwise a driver on a load sits at the load's estimated position on its road route
 * and a driver without one at their home base.
 */
export async function DriversMap({ drivers, now, gps }: { drivers: Driver[]; now: number; gps?: Map<string, VehicleLive> }) {
  const fixOf = (d: Driver) => {
    const v = d.vehicle ? gps?.get(d.vehicle.id) : undefined;
    return isFresh(v, now) ? v : undefined;
  };
  let onGps = 0;
  const onLoad = drivers.filter((d) => d.current_shipment && CITY_COORDS[d.current_shipment.origin_city] && CITY_COORDS[d.current_shipment.destination_city]);
  const roads = await roadPaths(onLoad.map((d) => [CITY_COORDS[d.current_shipment!.origin_city]!, CITY_COORDS[d.current_shipment!.destination_city]!]));
  const lines: MapLine[] = [];
  const points: MapPoint[] = [];
  onLoad.forEach((d, i) => {
    const s = d.current_shipment!;
    const road = roads[i] ?? [CITY_COORDS[s.origin_city]!, CITY_COORDS[s.destination_city]!];
    const moving = ["picked_up", "in_transit", "out_for_delivery"].includes(s.status);
    const start = new Date(s.pickup_window_start).getTime();
    const end = new Date(s.eta ?? s.delivery_window_end).getTime();
    const t = !moving ? 0 : end > start ? Math.min(0.97, Math.max(0.03, (now - start) / (end - start))) : 0.5;
    const late = s.delay_minutes > 0 || s.status === "failed";
    const risk = !late && s.risk_level !== "low";
    lines.push({ coords: road, color: late ? TONE_COLOR.late : risk ? TONE_COLOR.risk : "#9b9ba5", width: moving ? 3 : 2, dashed: !moving });
    const fix = fixOf(d);
    if (fix) onGps += 1;
    const [lng, lat] = fix ? [fix.lon, fix.lat] : alongPath(road, t);
    points.push({
      lng,
      lat,
      kind: s.status === "failed" ? "alert" : "vehicle",
      tone: late ? "bad" : risk ? "warn" : "dark",
      callout: {
        title: d.name,
        note: `${s.number} · ${late ? `+${s.delay_minutes} min` : (DRIVER_STATUS[d.status]?.label ?? d.status)}${fix ? ` · GPS ${motion(fix)}` : ""}`,
        tone: late ? "bad" : risk ? "warn" : undefined,
      },
    });
  });
  const parked = drivers.filter((d) => !onLoad.includes(d));
  let unplaced = 0;
  parked.forEach((d, i) => {
    const fix = fixOf(d);
    if (fix) {
      onGps += 1;
      points.push({ lng: fix.lon, lat: fix.lat, kind: "dot", tone: "dark", callout: { title: d.name, note: `${DRIVER_STATUS[d.status]?.label ?? d.status} · GPS ${motion(fix)}` } });
      return;
    }
    const at = placeOf(d.home_base);
    if (!at) {
      unplaced += 1;
      return;
    }
    // Small offsets so drivers at the same base don't sit on top of each other.
    points.push({ lng: at[0] + (i % 3) * 0.02, lat: at[1] + Math.floor(i / 3) * 0.015, kind: "dot", tone: "muted", callout: { title: d.name, note: `${DRIVER_STATUS[d.status]?.label ?? d.status} · ${d.home_base}`, tone: "muted" } });
  });

  return (
    <div className="relative h-[calc(100dvh-300px)] min-h-[480px] overflow-hidden rounded-2xl border border-line">
      <MapView className="absolute inset-0" points={points} lines={lines} padding={70} />
      <p className="absolute top-4 left-4 rounded-full bg-white px-3 py-1.5 text-[12px] shadow-card">
        <span className="num font-medium">{onLoad.length}</span> on a load · <span className="num font-medium">{parked.length - unplaced}</span> at their base
        {unplaced > 0 && <span className="text-muted"> · {unplaced} with no base we can place</span>}
      </p>
      <div className="absolute bottom-4 left-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-white px-3.5 py-2 text-[12px] shadow-card">
        {[
          ["#0e0e12", "On plan"],
          [TONE_COLOR.risk, "At risk"],
          [TONE_COLOR.late, "Late or failed"],
          ["#9b9ba5", "No load · at base"],
        ].map(([c, l]) => (
          <span key={l} className="flex items-center gap-1.5">
            <span className="size-2 rounded-full" style={{ background: c }} /> {l}
          </span>
        ))}
        <span className="text-muted">{onGps ? `${onGps} on live GPS · others estimated from the schedule` : "Positions estimated from the schedule"}</span>
      </div>
      <Link href="/tracking" className="absolute top-4 right-16 rounded-full bg-white px-3 py-1.5 text-[12px] font-medium text-brand shadow-card hover:underline">
        Live tracking →
      </Link>
    </div>
  );
}
