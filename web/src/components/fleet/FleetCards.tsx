import clsx from "clsx";
import { AlertTriangle, ChevronRight, MapPin } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { TruckArt, VehiclePhoto } from "@/components/tracking/TruckArt";

import { VehiclePhotoEditor } from "./VehiclePhotoEditor";
import { Pill, shipmentState } from "@/components/ui";
import type { Vehicle } from "@/lib/api";
import { serviceUrgency, URGENCY_CLASS, VEHICLE_STATUS } from "@/lib/fleet";
import { fmtDay, fmtInt, fmtTime } from "@/lib/format";

import { DotPill, Meter } from "./FleetUI";

type Brief = {
  id: string;
  number: string;
  status: string;
  origin_city: string;
  destination_city: string;
  pickup_window_start: string;
  delivery_window_end: string;
  eta: string | null;
  delay_minutes: number;
  risk_level: string;
  route_label: string;
  distance_mi: number;
};

/** Share of the time between pickup and ETA that has passed. An estimate by schedule, not GPS. */
function scheduleShare(s: Brief, now: number) {
  const start = new Date(s.pickup_window_start).getTime();
  const end = new Date(s.eta ?? s.delivery_window_end).getTime();
  if (end <= start) return 0.5;
  return Math.min(0.97, Math.max(0.03, (now - start) / (end - start)));
}

/**
 * The current load as the reference draws it: a status line, a two-stop progress track (the
 * truck's place on it is estimated from the schedule, and labelled so) and the ETA on the right.
 */
/** Server render time; only used to place the truck on the schedule track. */
const currentTime = () => Date.now();

export function CurrentLoadCard({ s, tz, lead, extra }: { s: Brief | null; tz: string; lead: ReactNode; extra?: string }) {
  if (!s)
    return (
      <section className="flex items-center gap-3 rounded-3xl bg-panel p-5">
        {lead}
        <p className="text-[13px] text-muted">{extra ?? "No load right now."}</p>
      </section>
    );
  const st = shipmentState(s);
  const late = s.delay_minutes > 0;
  const moving = ["picked_up", "in_transit", "out_for_delivery"].includes(s.status);
  const share = moving ? scheduleShare(s, currentTime()) : 0;
  const pct = `${Math.round(share * 100)}%`;
  return (
    <section className="flex flex-col gap-5 rounded-3xl bg-panel p-5">
      <div className="flex flex-wrap items-center gap-3">
        {lead}
        <Link href={`/shipments/${s.id}`} className="min-w-0 truncate text-[13px] hover:text-brand">
          On <span className="num font-medium">{s.number}</span>
          {extra ? ` · ${extra}` : ""}
          {s.route_label ? <span className="text-muted"> · {s.route_label}</span> : null}
          {s.distance_mi ? <span className="text-muted"> · {fmtInt(s.distance_mi)} mi</span> : null}
        </Link>
        <span className="ml-auto">
          <Pill tone={st.tone} icon={st.tone === "warn" || st.tone === "bad" ? <AlertTriangle size={13} /> : undefined}>
            {st.label}
          </Pill>
        </span>
      </div>
      <div className="flex items-end gap-8">
        <div className="min-w-0 flex-1 pb-1">
          <div className="relative mx-2 h-3">
            <span aria-hidden className="absolute top-1/2 right-0 left-0 h-[3px] -translate-y-1/2 rounded-full bg-line-strong" />
            <span aria-hidden className={clsx("absolute top-1/2 left-0 h-[3px] -translate-y-1/2 rounded-full", late ? "bg-bad" : "bg-ink")} style={{ width: pct }} />
            <span aria-hidden className="absolute top-1/2 left-0 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink" />
            <span aria-hidden className="absolute top-1/2 right-0 size-3 translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-ink bg-white" />
            {moving && (
              <span
                aria-hidden
                className={clsx("absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white shadow-card", late ? "bg-bad" : "bg-brand")}
                style={{ left: pct }}
              />
            )}
          </div>
          <div className="mt-3 flex justify-between gap-4 text-[12px] leading-4">
            <span>
              <span className="block font-medium">{s.origin_city}</span>
              <span className="num text-muted">
                Pickup {fmtDay(s.pickup_window_start, tz)} {fmtTime(s.pickup_window_start, tz)}
              </span>
            </span>
            {moving && <span className="self-end text-muted">Position estimated from the schedule</span>}
            <span className="text-right">
              <span className="block font-medium">{s.destination_city}</span>
              <span className={clsx("num", late ? "text-bad" : "text-muted")}>Deliver by {fmtTime(s.delivery_window_end, tz)}</span>
            </span>
          </div>
        </div>
        <div className="shrink-0 text-right">
          <p className="eyebrow">ETA now</p>
          <p className={clsx("num text-[24px] leading-8 font-semibold tracking-[-0.02em]", late ? "text-bad" : "text-ink")}>{s.eta ? fmtTime(s.eta, tz) : "—"}</p>
          <p className={clsx("text-[12px]", late ? "text-bad" : "text-muted")}>{late ? `+${s.delay_minutes} min vs plan` : s.eta ? "on plan" : "not tracked yet"}</p>
        </div>
      </div>
    </section>
  );
}

/** Small stat tile: eyebrow, 24px number, caption. */
export function StatTile({ label, value, note, tone }: { label: string; value: string; note: ReactNode; tone?: "warn" | "ok" | "bad" }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-[20px] bg-panel p-4">
      <p className="eyebrow truncate">{label}</p>
      <p className="num truncate text-[24px] leading-7 tracking-[-0.02em]">{value}</p>
      <p className={clsx("truncate text-[12px]", tone === "warn" ? "text-warn" : tone === "ok" ? "text-ok" : tone === "bad" ? "text-bad" : "text-muted")}>{note}</p>
    </div>
  );
}

const fuelTone = (v: Vehicle) => (v.fuel_pct === null ? "ink" : v.fuel_pct < 20 ? "bad" : v.low_fuel ? "warn" : "ok");

/** A vehicle as the reference's fleet card: illustration header, code, three stats, a status line. */
export function VehicleCard({ v, driverSlot, href = `/vehicles/${v.id}`, canManage = false }: { v: Vehicle; driverSlot?: ReactNode; href?: string; canManage?: boolean }) {
  const st = VEHICLE_STATUS[v.status] ?? { label: v.status, tone: "neutral" as const };
  const due = serviceUrgency(v);
  const s = v.current_shipment;
  return (
    <article className="group relative flex w-full flex-col overflow-hidden rounded-3xl border border-line bg-white p-2 transition-shadow hover:shadow-pop">
      <div className={clsx("relative h-[150px] overflow-hidden rounded-2xl bg-[linear-gradient(180deg,#f3f2f7_0%,#e9e8ef_100%)]", !v.has_photo && "px-8 pt-6")}>
        {v.has_photo ? (
          <VehiclePhoto id={v.id} version={v.photo_version} label={v.code} className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <TruckArt equipment={v.kind} vehicle={v} />
        )}
        <span className="absolute top-3 left-3">
          <DotPill tone={st.tone} className="bg-white/90 backdrop-blur">
            {st.label}
          </DotPill>
        </span>
        {v.alerts.length > 0 && (
          <span className="absolute top-3 right-3 flex h-[22px] max-w-[60%] items-center gap-1 rounded-full bg-white/90 px-2 text-[12px] font-medium text-warn backdrop-blur" title={v.alerts.join("\n")}>
            <AlertTriangle size={12} className="shrink-0" />
            <span className="truncate">{v.alerts.length === 1 ? v.alerts[0] : `${v.alerts.length} alerts`}</span>
          </span>
        )}
        {canManage && <VehiclePhotoEditor id={v.id} code={v.code} hasPhoto={v.has_photo} compact className="absolute right-3 bottom-3 z-[2] flex items-center gap-1.5" />}
      </div>
      <div className="flex flex-col gap-3 px-2 pt-3 pb-1">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1 leading-tight">
            <Link href={href} className="text-[18px] font-medium after:absolute after:inset-0 after:content-[''] group-hover:text-brand">
              {v.code}
            </Link>
            <p className="mt-0.5 truncate text-[12px] text-muted">
              {[v.year, v.make, v.model].filter(Boolean).join(" ") || "—"}
              {v.kind ? ` · ${v.kind}` : ""}
            </p>
          </div>
          {driverSlot}
        </div>
        <dl className="grid grid-cols-3 border-t border-line pt-3">
          <div className="min-w-0 pr-3">
            <dt className="eyebrow">Fuel</dt>
            <dd className="num mt-1 text-[13px]">{v.fuel_pct !== null ? `${v.fuel_pct}%` : "—"}</dd>
            <Meter value={(v.fuel_pct ?? 0) / 100} tone={fuelTone(v)} className="mt-1.5 !w-full max-w-[90px]" />
          </div>
          <div className="min-w-0 border-l border-line px-3">
            <dt className="eyebrow">Odometer</dt>
            <dd className="num mt-1 truncate text-[13px]">{v.odometer_mi ? `${fmtInt(v.odometer_mi)} mi` : "—"}</dd>
          </div>
          <div className="min-w-0 border-l border-line pl-3">
            <dt className="eyebrow">Service</dt>
            <dd className={clsx("mt-1 truncate text-[13px]", due.tone === "ok" || due.tone === "muted" ? "text-ink" : URGENCY_CLASS[due.tone])} title={due.text}>
              {due.text.split(" · ")[0]}
            </dd>
          </div>
        </dl>
        <p className="flex items-center gap-2 border-t border-line pt-3 text-[12px] text-ink-2">
          <MapPin size={14} className="shrink-0 text-muted" />
          <span className="min-w-0 flex-1 truncate">
            {s ? `On ${s.number} · ${s.origin_city} → ${s.destination_city}` : v.status === "in_service" ? `${v.home_base || "Home terminal"} · available` : v.home_base || "—"}
          </span>
          <ChevronRight size={14} className="shrink-0 text-muted" />
        </p>
      </div>
    </article>
  );
}
