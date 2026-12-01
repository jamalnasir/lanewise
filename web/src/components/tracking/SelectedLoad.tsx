import clsx from "clsx";
import { ArrowRight, MessageSquare, Phone, X } from "lucide-react";
import Link from "next/link";

import { AgentOrb, Avatar, StatusPill } from "@/components/ui";
import type { Driver, Shipment, Suggestion, Vehicle } from "@/lib/api";
import { fmtDay, fmtInt, fmtTime, fmtWindow, readableStatus } from "@/lib/format";

const DUTY: Record<string, string> = { on_duty: "On duty", on_break: "On break", off_duty: "Off duty" };

function Metric({ label, value, note, tone }: { label: string; value: string; note: string; tone?: "bad" | "ok" | "muted" }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl bg-panel p-3">
      <dt className="eyebrow truncate">{label}</dt>
      <dd className="contents">
        <span className={clsx("num truncate text-[24px] leading-7 font-normal tracking-[-0.8px]", tone === "bad" && "text-bad")}>{value}</span>
        <span className={clsx("num truncate text-[12px] leading-4", tone === "bad" ? "text-bad" : tone === "ok" ? "text-ok" : "text-muted")}>{note}</span>
      </dd>
    </div>
  );
}

/** The selected load, docked over the right of the map like the reference's vehicle panel. */
export function SelectedLoad({
  s,
  progress,
  vehicle,
  driver,
  suggestion,
  closeHref,
  tz,
}: {
  s: Shipment;
  progress: number;
  vehicle?: Vehicle;
  driver?: Driver;
  suggestion?: Suggestion;
  closeHref: string;
  tz: string;
}) {
  const late = s.delay_minutes > 0;
  const last = s.events[s.events.length - 1];
  const events = [...s.events].reverse().slice(0, 4);
  const doneMi = s.distance_mi ? Math.round(s.distance_mi * progress) : null;
  const tel = driver?.phone ? `tel:${driver.phone.replace(/[^\d+]/g, "")}` : null;
  return (
    <section aria-label={`Selected load ${s.number}`} className="flex min-h-full flex-col gap-4 rounded-3xl bg-white p-5 shadow-[0_4px_12px_-2px_rgba(10,15,31,0.06),0_1px_3px_rgba(10,15,31,0.04)]">
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="eyebrow flex items-center gap-2 !text-brand" title="Position estimated from pickup time and ETA. No live GPS is connected.">
            <span className="h-1.5 w-1.5 rounded-full bg-brand" />
            Estimated · {s.number}
            {last ? ` · ${fmtTime(last.occurred_at, tz)}` : ""}
          </p>
          <h2 className="truncate text-[15px] leading-5 font-medium">{s.vehicle_label || "No vehicle assigned"}</h2>
          <p className="truncate text-[12px] leading-4 text-muted">
            {[s.equipment, `${s.origin_city} → ${s.destination_city}`].filter(Boolean).join(" · ")}
          </p>
        </div>
        <Link href={closeHref} scroll={false} aria-label="Close" className="-mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-panel">
          <X size={16} />
        </Link>
      </header>

      <div className="flex items-center justify-between gap-3 rounded-xl bg-panel px-3 py-2.5">
        <StatusPill {...s} />
        <span className="truncate text-[12px] text-muted">{s.customer_name}</span>
      </div>

      {s.driver_name ? (
        <div className="flex items-center gap-3">
          <Avatar name={s.driver_name} size={36} />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            {s.driver_id ? (
              <Link href={`/drivers/${s.driver_id}`} className="w-fit truncate text-[13px] leading-[18px] font-medium hover:underline">
                {s.driver_name}
              </Link>
            ) : (
              <span className="truncate text-[13px] leading-[18px] font-medium">{s.driver_name}</span>
            )}
            {driver && (
              <p className="truncate text-[12px] leading-4 text-muted">
                {[driver.license_class, DUTY[driver.duty_status] ?? null, driver.home_base].filter(Boolean).join(" · ")}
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
              <MessageSquare size={14} />
            </Link>
          )}
          {tel && (
            <a href={tel} aria-label={`Call ${s.driver_name}`} title={driver?.phone} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line-strong bg-white hover:bg-panel">
              <Phone size={14} />
            </a>
          )}
        </div>
      ) : (
        <p className="text-[12px] text-muted">No driver assigned.</p>
      )}

      <dl className="grid grid-cols-2 gap-2">
        <Metric label="ETA" value={s.eta ? fmtTime(s.eta, tz) : "—"} note={late ? `+${s.delay_minutes} min vs plan` : s.eta ? "On plan" : "Not tracked yet"} tone={late ? "bad" : s.eta ? "ok" : "muted"} />
        <Metric label="Progress" value={`${Math.round(progress * 100)}%`} note="By schedule (est.)" />
        <Metric label="Fuel" value={vehicle?.fuel_pct != null ? `${vehicle.fuel_pct}%` : "—"} note={vehicle?.fuel_pct != null ? (vehicle.low_fuel ? "Low · last reported" : "Last reported") : "Not reported"} tone={vehicle?.low_fuel ? "bad" : "muted"} />
        <Metric label="Load" value={`${s.pallets} plt`} note={`${fmtInt(s.weight_lb)} lb`} />
      </dl>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3 text-[12px] leading-4">
          <span className="truncate font-medium">
            {s.origin_city} · <span className="num">{fmtTime(s.pickup_window_start, tz)}</span>
          </span>
          <span className={clsx("num shrink-0 font-medium", late ? "text-bad" : "text-brand")}>ETA {fmtTime(s.eta, tz)}</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-panel-2">
          <div className={clsx("h-full rounded-full", late ? "bg-bad" : "bg-brand")} style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
        <div className="flex items-center justify-between gap-3 text-[12px] leading-4 text-muted">
          <span className="num truncate">{doneMi != null ? `≈ ${fmtInt(doneMi)} of ${fmtInt(s.distance_mi)} mi` : "Distance not set"}</span>
          <span className="num shrink-0">
            Window {fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}
          </span>
        </div>
      </div>

      {suggestion && (
        <div className="flex flex-col items-start gap-3 rounded-xl bg-brand-50 p-4">
          <p className="eyebrow flex items-center gap-2 !text-brand-600">
            <AgentOrb size={16} />
            {suggestion.agent_label}
          </p>
          <h3 className="text-[13px] leading-[18px] font-semibold">{suggestion.title}</h3>
          {suggestion.body && <p className="line-clamp-3 text-[12px] leading-4 text-ink-2">{suggestion.body}</p>}
          <Link
            href={suggestion.href || `/agents/${suggestion.agent}`}
            className="flex h-8 items-center gap-1.5 rounded-full bg-ink px-3 text-[12px] font-medium text-white hover:bg-ink-2"
          >
            Review suggestion <ArrowRight size={13} />
          </Link>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="eyebrow">Tracking events</h3>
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
            {events.map((e, i) => (
              <li key={e.id} className="relative flex flex-col gap-0.5 text-[12px] leading-4">
                <span aria-hidden className={clsx("absolute top-1 -left-5 h-[7px] w-[7px] rounded-full", i === 0 ? "bg-brand" : "bg-line-strong")} />
                <span className={clsx("min-w-0", i === 0 ? "font-medium" : "text-ink-2")}>{readableStatus(e.description)}</span>
                <span className="num text-muted">
                  {fmtTime(e.occurred_at, tz)} · {fmtDay(e.occurred_at, tz)}
                  {e.location ? ` · ${e.location}` : ""}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-[12px] text-muted">No tracking events yet.</p>
        )}
      </div>

      <Link href={`/shipments/${s.id}`} className="flex h-10 items-center justify-center gap-1.5 rounded-full bg-ink text-[13px] font-medium text-white hover:bg-ink-2">
        Open shipment <ArrowRight size={15} />
      </Link>
    </section>
  );
}
