import type { Tone } from "@/components/ui";

/** Driver and vehicle statuses as shown in the app (client-safe). */
export const DRIVER_STATUS: Record<string, { label: string; tone: Tone }> = {
  driving: { label: "Driving", tone: "brand" },
  assigned: { label: "Assigned", tone: "neutral" },
  available: { label: "Available", tone: "ok" },
  on_break: { label: "On break", tone: "warn" },
  off_duty: { label: "Off duty", tone: "neutral" },
};

export const VEHICLE_STATUS: Record<string, { label: string; tone: Tone }> = {
  in_service: { label: "In service", tone: "ok" },
  in_shop: { label: "In shop", tone: "warn" },
  out_of_service: { label: "Out of service", tone: "bad" },
};

export const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(1)}%`);
