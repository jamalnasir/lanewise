import clsx from "clsx";
import { ArrowRight, MessageSquare, Phone, Satellite, X } from "lucide-react";
import Link from "next/link";

import { Avatar, shipmentDriverPhoto, StatusPill } from "@/components/ui";
import type { Driver, DriverLive, Shipment, Suggestion, Vehicle, VehicleLive } from "@/lib/api";
import { fmtDay, fmtInt, fmtTime, fmtWindow, readableStatus } from "@/lib/format";
import { ago, ELD_DUTY, hosLine, isFresh, motion, PROVIDER_NAME } from "@/lib/telematics";

import { AgentCard } from "./AgentCard";
import { isWaiting, loadTone } from "./progress";
import { TruckArt } from "./TruckArt";

const DUTY: Record<string, string> = { on_duty: "On duty", on_break: "On break", off_duty: "Off duty" };
const EVENTS_SHOWN = 6;

type Tone = "bad" | "ok" | "warn" | "muted";
const NOTE_TONE: Record<Tone, string> = { bad: "text-bad", ok: "text-ok", warn: "text-warn", muted: "text-muted" };

function Metric({ label, value, note, tone = "muted", valueTone }: { label: string; value: string; note: string; tone?: Tone; valueTone?: "bad" }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-3xl bg-panel p-3">
      <dt className="eyebrow truncate !tracking-[0.6px]">{label}</dt>
      <dd className="contents">
        <span className={clsx("num truncate text-[24px] leading-7 font-normal tracking-[-0.8px]", valueTone === "bad" && "text-bad")}>{value}</span>
        <span className={clsx("num truncate text-[12px] leading-4", NOTE_TONE[tone])}>{note}</span>
      </dd>
    </div>
  );
}

/** "2h 09m" / "48m". */
function duration(ms: number) {
  const m = Math.max(0, Math.round(ms / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`;
}

/** The selected load, docked over the right of the map like the reference's vehicle panel. */
export function SelectedLoad({
  s,
  progress,
  vehicle,
  driver,
  gps,
  hos,
  suggestion,
  canAct,
  closeHref,
  now,
  tz,
}: {
  s: Shipment;
  progress: number;
  vehicle?: Vehicle;
  driver?: Driver;
  /** The truck's latest GPS reading from Samsara or Motive, when connected. */
  gps?: VehicleLive;
  /** The driver's hours-of-service clocks from their ELD, when connected. */
  hos?: DriverLive;
  suggestion?: Suggestion;
  canAct: boolean;
  closeHref: string;
  now: number;
  tz: string;
}) {
  const failed = s.status === "failed";
  const late = s.delay_minutes > 0 || failed;
  const waiting = isWaiting(s);
  const delivered = s.status === "delivered";
  const tone = loadTone(s);
  const last = s.events[s.events.length - 1];
  const events = [...s.events].reverse();
  const doneMi = s.distance_mi ? Math.round(s.distance_mi * progress) : null;
  const tel = driver?.phone ? `tel:${driver.phone.replace(/[^\d+]/g, "")}` : null;
  const etaMs = s.eta ? new Date(s.eta).getTime() : null;
  const windowEnd = new Date(s.delivery_window_end).getTime();
  const pickupMs = new Date(s.pickup_window_start).getTime();
  const pastWindow = etaMs != null && etaMs > windowEnd;
  const pct = Math.round(progress * 100);
  const vehicleLine = vehicle ? [[vehicle.make, vehicle.model].filter(Boolean).join(" "), vehicle.year, vehicle.plate].filter(Boolean).join(" · ") : "";
  return (
    <section aria-label={`Selected load ${s.number}`} className="flex min-h-full flex-col gap-4 rounded-3xl bg-white p-5 shadow-[0_4px_12px_-2px_rgba(10,15,31,0.06),0_1px_3px_rgba(10,15,31,0.04)]">
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="eyebrow flex items-center gap-2 !tracking-[0.6px] !text-brand-600" title="Position estimated from pickup time and ETA. No live GPS is connected.">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand" />
            <span className="truncate">
              Estimated · {s.number}
              {last ? ` · ${fmtTime(last.occurred_at, tz)}` : ""}
            </span>
          </p>
          <h2 className="truncate text-[18px] leading-6 font-medium tracking-[-0.4px]">{s.vehicle_label || "No vehicle assigned"}</h2>
          <p className="truncate text-[12px] leading-4 text-muted">
            {[s.equipment, `${s.origin_city} → ${s.destination_city}`].filter(Boolean).join(" · ")}
          </p>
        </div>
        <Link href={closeHref} scroll={false} aria-label="Close" className="-mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-panel">
          <X size={16} />
        </Link>
      </header>

      {/* Visual: a drawing of the vehicle class, with the load's status */}
      <div className="relative h-[162px] shrink-0 rounded-3xl bg-panel px-3 pt-3 pb-2" title={vehicleLine || undefined}>
        <TruckArt equipment={s.equipment} vehicle={vehicle} />
        <span className="absolute top-3 left-3 [&>span]:px-2 [&>span]:py-[3px] [&>span]:shadow-[0_1px_2px_rgba(16,16,24,0.06)]">
          <StatusPill {...s} />
        </span>
      </div>

      {s.driver_name ? (
        <div className="flex items-center gap-3">
          <Avatar name={s.driver_name} size={36} src={shipmentDriverPhoto(s)} />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            {s.driver_id ? (
              <Link href={`/drivers/${s.driver_id}`} className="w-fit max-w-full truncate text-[13px] leading-[18px] font-medium hover:underline">
                {s.driver_name}
              </Link>
            ) : (
              <span className="truncate text-[13px] leading-[18px] font-medium">{s.driver_name}</span>
            )}
            {driver && (
              <p className="truncate text-[12px] leading-4 text-muted">
                {[driver.license_class, hos ? (ELD_DUTY[hos.duty_status] ?? null) : (DUTY[driver.duty_status] ?? null), driver.home_base].filter(Boolean).join(" · ")}
              </p>
            )}
          </div>
          {s.driver_id && (
            <Link
              href={`/inbox?compose=1&driver_id=${s.driver_id}`}
              aria-label={`Message ${s.driver_name}`}
              title="Message driver"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line-strong bg-white hover:bg-panel"
            >
              <MessageSquare size={15} />
            </Link>
          )}
          {tel && (
            <a href={tel} aria-label={`Call ${s.driver_name}`} title={driver?.phone} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line-strong bg-white hover:bg-panel">
              <Phone size={15} />
            </a>
          )}
        </div>
      ) : (
        <p className="text-[12px] text-muted">No driver assigned.</p>
      )}

      <dl className="grid grid-cols-2 gap-2">
        <Metric
          label="ETA"
          value={s.eta ? fmtTime(s.eta, tz) : "—"}
          note={
            failed
              ? "Exception"
              : s.delay_minutes > 0
                ? `+${s.delay_minutes} min vs plan`
                : delivered
                  ? "Delivered"
                  : waiting
                    ? `Pickup ${fmtTime(s.pickup_window_start, tz)}`
                    : s.eta
                      ? "On plan"
                      : "Not tracked yet"
          }
          tone={late ? "bad" : waiting ? "muted" : s.eta ? "ok" : "muted"}
        />
        <Metric label="Load" value={`${fmtInt(s.pallets)} pallet${s.pallets === 1 ? "" : "s"}`} note={`${fmtInt(s.weight_lb)} lb`} />
        <Metric
          label="Fuel"
          value={vehicle?.fuel_pct != null ? `${vehicle.fuel_pct}%` : "—"}
          note={vehicle?.fuel_pct != null ? (vehicle.low_fuel ? "Low · last reported" : "Last reported") : "Not reported"}
          tone={vehicle?.low_fuel ? "bad" : "muted"}
        />
        <Metric
          label={waiting ? "Pickup in" : "Time left"}
          value={
            waiting
              ? pickupMs > now
                ? duration(pickupMs - now)
                : "Due now"
              : delivered
                ? "Done"
                : etaMs != null
                  ? etaMs > now
                    ? duration(etaMs - now)
                    : "Due now"
                  : "—"
          }
          note={waiting ? `Window ends ${fmtTime(s.pickup_window_end, tz)}` : `${pastWindow ? "Past window" : "Window"} ${fmtTime(s.delivery_window_end, tz)}`}
          tone={!waiting && pastWindow ? "bad" : "muted"}
        />
      </dl>

      {gps && (
        <div className="flex items-start gap-2.5 rounded-3xl bg-panel p-3 text-[12px] leading-4" title={`Reported by ${PROVIDER_NAME[gps.provider] ?? gps.provider}`}>
          <Satellite size={15} className={clsx("mt-px shrink-0", isFresh(gps, now) ? "text-ok" : "text-muted")} />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-ink">
              {motion(gps)}
              {gps.location ? ` · ${gps.location}` : ""}
            </span>
            <span className="num block truncate text-muted">
              GPS {ago(gps.recorded_at, now)} · {PROVIDER_NAME[gps.provider] ?? gps.provider}
              {isFresh(gps, now) ? "" : " · last known"}
            </span>
          </span>
        </div>
      )}
      {hos && (
        <div className="flex items-start gap-2.5 rounded-3xl bg-panel p-3 text-[12px] leading-4" title="Time left on each hours-of-service clock, from the driver's ELD">
          <span className="eyebrow mt-px shrink-0 !tracking-[0.6px]">HOS</span>
          <span className="min-w-0 flex-1">
            <span className="num block truncate font-medium text-ink">{hosLine(hos)}</span>
            <span className="num block truncate text-muted">
              {ELD_DUTY[hos.duty_status] ?? "Status not reported"} · {PROVIDER_NAME[hos.provider] ?? hos.provider} {ago(hos.recorded_at, now)}
            </span>
          </span>
        </div>
      )}

      {/* Route progress: estimated from the schedule, not GPS */}
      <div className="flex flex-col gap-2" title="Progress estimated from pickup time and ETA. No live GPS is connected.">
        <div className="flex items-center justify-between gap-3 text-[12px] leading-4">
          <span className="truncate text-[#55565c]">
            {s.origin_city} · <span className="num">{fmtTime(s.pickup_window_start, tz)}</span>
          </span>
          <span className={clsx("num shrink-0 font-medium", tone === "late" ? "text-bad" : tone === "risk" ? "text-warn" : "text-ok")}>ETA {fmtTime(s.eta, tz)}</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-panel-2" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Estimated progress">
          <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
        </div>
        <div className="flex items-center justify-between gap-3 text-[12px] leading-4 text-muted">
          <span className="num truncate">
            {waiting ? "Not picked up" : doneMi != null ? `≈ ${fmtInt(doneMi)} of ${fmtInt(s.distance_mi)} mi (est.)` : "Distance not set"}
          </span>
          <span className="num shrink-0">Window {fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}</span>
        </div>
      </div>

      {suggestion && <AgentCard s={suggestion} canAct={canAct} />}

      {/* Stops */}
      <div className="flex flex-col gap-3">
        <h3 className="eyebrow !tracking-[0.6px]">Stops</h3>
        <ol className="relative flex flex-col gap-3">
          <span aria-hidden className="absolute top-[22px] bottom-[22px] left-[13px] w-px border-l border-dashed border-line-strong" />
          {[
            {
              key: "pickup",
              label: "Pickup",
              name: s.origin_name || s.origin_city,
              place: [s.origin_city, s.origin_region].filter(Boolean).join(", "),
              when: `${fmtDay(s.pickup_window_start, tz)} · ${fmtWindow(s.pickup_window_start, s.pickup_window_end, tz)}`,
              done: !waiting,
            },
            {
              key: "delivery",
              label: "Delivery",
              name: s.destination_name || s.destination_city,
              place: [[s.destination_city, s.destination_region].filter(Boolean).join(", "), s.customer_name].filter(Boolean).join(" · "),
              when: `${fmtDay(s.delivery_window_start, tz)} · ${fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}`,
              done: delivered,
            },
          ].map((stop) => (
            <li key={stop.key} className="relative flex items-start gap-3">
              <span
                aria-hidden
                className={clsx(
                  "num z-[1] flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-medium",
                  stop.done ? "bg-ink text-white" : "border border-line-strong bg-white text-ink-2",
                )}
              >
                {stop.key === "pickup" ? "A" : "B"}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[13px] leading-[18px] font-medium">{stop.name}</span>
                  <span className="shrink-0 text-[11px] leading-[14px] text-muted">{stop.label}</span>
                </div>
                <span className="truncate text-[12px] leading-4 text-muted">{stop.place}</span>
                <span className="num text-[12px] leading-4 text-ink-2">{stop.when}</span>
              </div>
            </li>
          ))}
        </ol>
      </div>

      {/* Tracking events */}
      <div className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="eyebrow !tracking-[0.6px]">Tracking events</h3>
          {s.tracking_number && (
            <span className="num truncate text-[12px] text-muted">
              {s.carrier ? `${s.carrier} · ` : ""}
              {s.tracking_number}
            </span>
          )}
        </div>
        {events.length ? (
          <ol className="relative flex flex-col gap-3 pl-5">
            <span aria-hidden className="absolute top-1.5 bottom-1.5 left-[3px] w-px bg-line-strong" />
            {events.slice(0, EVENTS_SHOWN).map((e, i) => (
              <li key={e.id} className="relative flex flex-col gap-0.5 text-[12px] leading-4">
                <span aria-hidden className={clsx("absolute top-1 -left-5 h-[7px] w-[7px] rounded-full", i === 0 ? "bg-brand ring-3 ring-brand-100" : "bg-line-strong")} />
                <span className={clsx("min-w-0", i === 0 ? "font-medium" : "text-ink-2")}>{readableStatus(e.description)}</span>
                <span className="num text-muted">
                  {fmtTime(e.occurred_at, tz)} · {fmtDay(e.occurred_at, tz)}
                  {e.location ? ` · ${e.location}` : ""}
                </span>
              </li>
            ))}
            {events.length > EVENTS_SHOWN && (
              <li className="text-[12px] leading-4 text-muted">
                {events.length - EVENTS_SHOWN} earlier event{events.length - EVENTS_SHOWN === 1 ? "" : "s"} on the shipment
              </li>
            )}
          </ol>
        ) : (
          <p className="text-[12px] text-muted">No tracking events yet.</p>
        )}
      </div>

      <div className="sticky bottom-0 -mx-5 -mb-5 mt-auto flex gap-2 rounded-b-3xl bg-white px-5 pt-3 pb-5">
        <Link href={`/shipments/${s.id}`} className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full bg-ink text-[13px] font-medium text-white hover:bg-ink-2">
          Open shipment <ArrowRight size={15} />
        </Link>
        {s.driver_id && (
          <Link
            href={`/drivers/${s.driver_id}`}
            className="flex h-10 items-center justify-center rounded-full border border-line-strong bg-white px-4 text-[13px] font-medium hover:bg-panel"
          >
            Driver
          </Link>
        )}
      </div>
    </section>
  );
}
