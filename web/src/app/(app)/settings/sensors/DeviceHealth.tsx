"use client";

import { BatteryLow, WifiOff } from "lucide-react";

import { useTimeZone } from "@/components/TimeZone";
import type { DeviceT } from "@/lib/api";
import { timeAgo } from "@/lib/format";

/** Offline and low-battery badges for a sensor (nothing when it's fine). */
export function DeviceHealth({ device }: { device: DeviceT }) {
  const tz = useTimeZone();
  if (!device.offline_since && !device.low_battery) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {device.offline_since && (
        <span
          className="inline-flex items-center gap-1 rounded-full bg-bad-bg px-2 py-0.5 text-[11.5px] font-medium text-bad"
          title={device.last_seen_at ? `Last reading ${timeAgo(device.last_seen_at, tz)}` : "No reading on this shipment yet"}
        >
          <WifiOff size={12} /> Offline
        </span>
      )}
      {device.low_battery && (
        <span className="inline-flex items-center gap-1 rounded-full bg-warn-bg px-2 py-0.5 text-[11.5px] font-medium text-warn">
          <BatteryLow size={12} /> {device.last_battery_pct ?? "?"}%
        </span>
      )}
    </span>
  );
}
