import type { Shipment } from "@/lib/api";

/** On the road: picked up and not yet delivered. */
export const MOVING_STATUSES = ["picked_up", "in_transit", "out_for_delivery"];
/** Booked or assigned: the truck hasn't collected it yet. */
export const isWaiting = (s: Shipment) => s.status === "booked" || s.status === "assigned";
export const isMoving = (s: Shipment) => MOVING_STATUSES.includes(s.status);
/** Delayed, at risk, or failed: the Alerts tab. */
export const isAlert = (s: Shipment) => s.status === "failed" || s.delay_minutes > 0 || (s.risk_level !== "low" && s.status !== "booked");

/**
 * Progress by schedule: the share of the time between pickup and ETA that has passed.
 * This is an estimate, not GPS: we have no live vehicle positions yet. Loads not picked up yet
 * sit at 0; delivered ones at 1.
 */
export function scheduleProgress(s: Shipment, now: number) {
  if (isWaiting(s)) return 0;
  if (s.status === "delivered") return 1;
  const start = new Date(s.pickup_window_start).getTime();
  const end = new Date(s.eta ?? s.delivery_window_end).getTime();
  if (end <= start) return 0.5;
  return Math.min(0.97, Math.max(0.03, (now - start) / (end - start)));
}

export type LoadTone = "late" | "risk" | "ok";

export const loadTone = (s: Shipment): LoadTone =>
  s.delay_minutes > 0 || s.status === "failed" ? "late" : s.risk_level !== "low" && s.status !== "booked" ? "risk" : "ok";

/** Map colours per tone: routes and markers share them, and the legend shows them. */
export const TONE_COLOR: Record<LoadTone, string> = { ok: "#0e0e12", risk: "#f59e0b", late: "#e5484d" };
/** Delivered today, drawn at the destination. */
export const DONE_COLOR = "#a1a1a8";

/** YYYY-MM-DD of an instant in a time zone. */
export const dayKey = (iso: string | number | Date, tz: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
