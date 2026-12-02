import type { DispatchTimeline } from "@/lib/api";

/**
 * The hours a dispatch timeline shows. Today: `span` hours starting 3 hours before now (the
 * reference shows a working day around the current time, e.g. 08:00–18:00 at 11:00), kept inside
 * the day. Other days, or no "now": the range the data spans.
 */
export function timelineWindow(data: DispatchTimeline, span = 10): [number, number] {
  const now = data.now_hour;
  if (now === null || now === undefined) return [data.start_hour, data.end_hour];
  const start = Math.min(Math.max(0, Math.floor(now) - 3), 24 - span);
  const end = start + span;
  // Only narrow to "around now" when that window has loads in it; otherwise (e.g. a night shift
  // that's over) show the hours the loads actually run, so the timeline isn't empty.
  const bars = [...data.rows.flatMap((r) => r.blocks), ...data.unassigned];
  const anyInside = bars.some((b) => b.end > start && b.start < end);
  return anyInside ? [start, end] : [data.start_hour, data.end_hour];
}

export const hourLabel = (h: number) => `${String(h % 24).padStart(2, "0")}:00`;
