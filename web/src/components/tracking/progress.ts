import type { Shipment } from "@/lib/api";

/**
 * Progress by schedule: the share of the time between pickup and ETA that has passed.
 * This is an estimate, not GPS: we have no live vehicle positions yet.
 */
export function scheduleProgress(s: Shipment, now: number) {
  const start = new Date(s.pickup_window_start).getTime();
  const end = new Date(s.eta ?? s.delivery_window_end).getTime();
  if (end <= start) return 0.5;
  return Math.min(0.97, Math.max(0.03, (now - start) / (end - start)));
}

export type LoadTone = "late" | "risk" | "ok";

export const loadTone = (s: Shipment): LoadTone => (s.delay_minutes > 0 ? "late" : s.risk_level !== "low" ? "risk" : "ok");

/** Map colours per tone: routes and markers share them, and the legend shows them. */
export const TONE_COLOR: Record<LoadTone, string> = { ok: "#0e0e12", risk: "#f59e0b", late: "#e5484d" };
