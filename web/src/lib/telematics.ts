import type { DriverLive, TelematicsLive, VehicleLive } from "@/lib/api";

/** A GPS fix older than this isn't used as the truck's position on the map. */
export const FRESH_MINUTES = 30;

export const PROVIDER_NAME: Record<string, string> = { samsara: "Samsara", motive: "Motive" };

export const ELD_DUTY: Record<string, string> = {
  driving: "Driving",
  on_duty: "On duty",
  off_duty: "Off duty",
  sleeper: "Sleeper berth",
};

export function liveIndex(live: TelematicsLive | null) {
  return {
    vehicles: new Map((live?.vehicles ?? []).map((v) => [v.vehicle_id, v] as const)),
    drivers: new Map((live?.drivers ?? []).map((d) => [d.driver_id, d] as const)),
  };
}

export function ageMinutes(iso: string, now: number) {
  return Math.max(0, (now - new Date(iso).getTime()) / 60000);
}

export function isFresh(v: VehicleLive | undefined, now: number): v is VehicleLive {
  return !!v && ageMinutes(v.recorded_at, now) <= FRESH_MINUTES;
}

/** "3 min ago", "2 h ago", "4 d ago". */
export function ago(iso: string, now: number) {
  const m = Math.round(ageMinutes(iso, now));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} d ago`;
}

/** "5h 00m" / "48m" from seconds. */
export function hm(seconds: number | null | undefined) {
  if (seconds == null) return "—";
  const m = Math.max(0, Math.round(seconds / 60));
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`;
}

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
export function compass(deg: number | null | undefined) {
  if (deg == null) return "";
  return COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]!;
}

/** "54 mph E" / "Stopped". */
export function motion(v: VehicleLive) {
  if (v.speed_mph == null) return "Speed not reported";
  if (v.speed_mph < 1) return "Stopped";
  return `${Math.round(v.speed_mph)} mph${v.heading != null ? ` ${compass(v.heading)}` : ""}`;
}

/** "Drive 5h 00m · Shift 7h 00m · Cycle 40h 00m" — the time left on each HOS clock. */
export function hosLine(h: DriverLive) {
  return [`Drive ${hm(h.drive_left_s)}`, `Shift ${hm(h.shift_left_s)}`, `Cycle ${hm(h.cycle_left_s)}`].join(" · ");
}
