import clsx from "clsx";
import { Truck } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { scheduleProgress } from "@/components/tracking/progress";
import { TruckArt } from "@/components/tracking/TruckArt";
import { AgentOrb, Avatar, shipmentDriverPhoto, StatusPill } from "@/components/ui";
import type { Driver, Shipment, Suggestion, Vehicle } from "@/lib/api";
import { fmtInt, fmtTime, fmtWindow, timeAgo } from "@/lib/format";

const DUTY: Record<string, string> = { on_duty: "On duty", on_break: "On break", off_duty: "Off duty", driving: "Driving" };
const ON_ROAD = ["picked_up", "in_transit", "out_for_delivery"];

function Callout({ label, children, className }: { label?: string; children: ReactNode; className?: string }) {
  return (
    <div className={clsx("absolute z-[1] max-w-[46%] rounded-xl bg-white px-2.5 py-2 shadow-[0_1px_3px_rgba(16,16,24,0.08)]", className)}>
      {label && <p className="eyebrow !text-[10px] !tracking-[0.6px]">{label}</p>}
      <div className="truncate text-[13px] font-medium">{children}</div>
    </div>
  );
}

function Stat({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "bad" | "warn" | "ok" }) {
  const color = tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : tone === "ok" ? "text-ok" : "";
  return (
    <div className="text-right">
      <p className="eyebrow">{label}</p>
      <p className={clsx("num mt-1 text-[24px] leading-7 font-semibold tracking-[-0.02em]", color)}>{value}</p>
      {note && <p className={clsx("num mt-0.5 text-[12px]", color || "text-muted")}>{note}</p>}
    </div>
  );
}

/**
 * The top-left panel of a shipment: lane, window and ETA, a drawing of the vehicle class with
 * what we know about the load, and the run from pickup to delivery. Progress along the run is
 * estimated from the schedule (pickup time to ETA); no live GPS is connected.
 */
export function ShipmentHero({
  s,
  driver,
  vehicle,
  suggestion,
  tz,
  now,
}: {
  s: Shipment;
  driver?: Driver;
  vehicle?: Vehicle;
  suggestion?: Suggestion;
  tz: string;
  now: number;
}) {
  const late = s.delay_minutes > 0;
  const onRoad = ON_ROAD.includes(s.status);
  const delivered = s.status === "delivered";
  const progress = delivered ? 1 : onRoad || s.status === "failed" ? scheduleProgress(s, now) : 0;
  const pct = Math.round(progress * 100);
  const risky = s.risk_level !== "low" && !delivered;
  const etaTone = s.status === "failed" || late ? "bad" : risky ? "warn" : s.eta ? "ok" : undefined;
  const pickupEvent = s.events.find((e) => e.status === "picked_up");
  const deliveredEvent = s.events.findLast((e) => e.status === "delivered");

  return (
    <section className="rounded-3xl bg-panel px-6 pt-6 pb-5" aria-label="Shipment overview">
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          {suggestion ? (
            <p className="eyebrow mb-2 flex w-fit items-center gap-2 rounded-full bg-white py-1 pr-3 pl-1 !text-brand-600 shadow-[0_1px_2px_rgba(16,16,24,0.05)]">
              <AgentOrb size={18} />
              {suggestion.agent_label} flagged · {timeAgo(suggestion.created_at, tz)}
            </p>
          ) : (
            <p className="eyebrow mb-2">{s.route_label || "Lane"}</p>
          )}
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-[20px] leading-7 tracking-[-0.4px]">
              {s.origin_city} → {s.destination_city}
            </h2>
            <span className="[&>span]:px-2 [&>span]:py-0.5">
              <StatusPill {...s} />
            </span>
          </div>
          <p className="mt-1 truncate text-[12px] text-muted">
            {s.number} · {s.customer_name} · {fmtInt(s.pallets)} pallet{s.pallets === 1 ? "" : "s"}
          </p>
        </div>
        <div className="flex gap-7">
          <Stat label="Window" value={fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)} />
          {delivered ? (
            <Stat label="Delivered" value={fmtTime(deliveredEvent?.occurred_at ?? s.eta, tz)} note="Completed" tone="ok" />
          ) : (
            <Stat
              label="ETA now"
              value={s.eta ? fmtTime(s.eta, tz) : "—"}
              note={late ? `+${s.delay_minutes} min vs plan` : s.eta ? (risky ? "At risk" : "On plan") : "Not tracked yet"}
              tone={etaTone}
            />
          )}
        </div>
      </header>

      {/* Drawing of the vehicle class with what we know about the load */}
      <div className="relative mx-auto mt-3 h-[196px]" title={vehicle ? [vehicle.make, vehicle.model, vehicle.year, vehicle.plate].filter(Boolean).join(" · ") : undefined}>
        <div className="absolute inset-x-[22%] top-2 bottom-0">
          <TruckArt equipment={s.equipment} vehicle={vehicle} />
        </div>
        <Callout className="top-1 left-0">
          {s.driver_name ? (
            <span className="flex items-center gap-2">
              <Avatar name={s.driver_name} size={24} src={shipmentDriverPhoto(s)} />
              <span className="min-w-0 leading-tight">
                {s.driver_id ? (
                  <Link href={`/drivers/${s.driver_id}`} className="block truncate hover:underline">
                    {s.driver_name}
                  </Link>
                ) : (
                  <span className="block truncate">{s.driver_name}</span>
                )}
                <span className="block truncate text-[11px] font-normal text-muted">
                  {[s.vehicle_label.split(" · ")[0], driver ? DUTY[driver.duty_status] : null].filter(Boolean).join(" · ") || "No vehicle"}
                </span>
              </span>
            </span>
          ) : (
            <span className="text-muted">No driver assigned</span>
          )}
        </Callout>
        <Callout label="Fuel" className="bottom-3 left-0">
          {vehicle?.fuel_pct != null ? (
            <span className={clsx("num", vehicle.low_fuel && "text-bad")}>
              {vehicle.fuel_pct}% <span className="text-[11px] font-normal text-muted">last reported</span>
            </span>
          ) : (
            <span className="font-normal text-muted">Not reported</span>
          )}
        </Callout>
        <Callout label="Equipment" className="top-5 right-0">
          {s.equipment || vehicle?.kind || "Not set"}
        </Callout>
        <Callout label="Load" className="right-0 bottom-7">
          <span className="num">
            {fmtInt(s.pallets)}
            {vehicle?.capacity_pallets ? ` / ${vehicle.capacity_pallets}` : ""} pallets · {fmtInt(s.weight_lb)} lb
          </span>
        </Callout>
      </div>

      {/* The run from pickup to delivery (position estimated from the schedule) */}
      <div className="mt-4" title={onRoad ? "Position estimated from pickup time and ETA. No live GPS is connected." : undefined}>
        <div className="relative mx-1.5 h-6">
          <span className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-line-strong" />
          <span
            className={clsx("absolute top-1/2 left-0 h-[3px] -translate-y-1/2 rounded-full", late || s.status === "failed" ? "bg-bad" : "bg-ink")}
            style={{ width: `${pct}%` }}
          />
          <span className="absolute top-1/2 left-0 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink" />
          <span
            className={clsx(
              "absolute top-1/2 right-0 h-3.5 w-3.5 translate-x-1/2 -translate-y-1/2 rounded-full border-[2.5px] border-ink",
              delivered ? "bg-ink" : "bg-white",
            )}
          />
          {(onRoad || s.status === "failed") && (
            <span
              className={clsx(
                "absolute top-1/2 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full text-white ring-3 ring-panel",
                late || s.status === "failed" ? "bg-bad" : "bg-ink",
              )}
              style={{ left: `${pct}%` }}
              aria-label={`About ${pct}% of the way (estimated)`}
            >
              <Truck size={12} />
            </span>
          )}
        </div>
        <div className="mt-2 flex items-start justify-between gap-4 text-[12px]">
          <div className="min-w-0">
            <p className="truncate font-medium">{s.origin_name || s.origin_city}</p>
            <p className="num text-muted">{pickupEvent ? `Picked up ${fmtTime(pickupEvent.occurred_at, tz)}` : `Pickup ${fmtWindow(s.pickup_window_start, s.pickup_window_end, tz)}`}</p>
          </div>
          {onRoad && (
            <div className="min-w-0 text-center">
              <p className="truncate font-medium">≈ {s.distance_mi ? `${fmtInt(Math.round(s.distance_mi * progress))} of ${fmtInt(s.distance_mi)} mi` : `${pct}%`}</p>
              <p className="text-muted">Estimated · no GPS</p>
            </div>
          )}
          <div className="min-w-0 text-right">
            <p className="truncate font-medium">{s.destination_name || s.destination_city}</p>
            <p className={clsx("num", etaTone === "bad" ? "text-bad" : etaTone === "warn" ? "text-warn" : "text-muted")}>
              {delivered ? "Delivered" : `ETA ${fmtTime(s.eta, tz)}`}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
