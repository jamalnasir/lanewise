import { MapPin, PackageSearch, Thermometer } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";

import { DeliveryFeedback } from "@/components/tracking/DeliveryFeedback";
import { StatusPill } from "@/components/ui";
import { API_URL } from "@/lib/api";
import { brandStyle } from "@/lib/brand";
import type { components } from "@/lib/api-types";
import { fmtDay, fmtTime, fmtWindow } from "@/lib/format";
import { getTimeZone } from "@/lib/timezone";

type PublicTracking = components["schemas"]["PublicTrackingOut"];

function tempRange(min: string | null | undefined, max: string | null | undefined) {
  if (min != null && max != null) return `${Number(min)}–${Number(max)} °C`;
  return max != null ? `at most ${Number(max)} °C` : `at least ${Number(min)} °C`;
}

export const metadata: Metadata = { title: "Track your shipment", robots: { index: false, follow: false } };

function Card({ children }: { children: React.ReactNode }) {
  return <div className="rounded-2xl bg-white p-8 shadow-card">{children}</div>;
}

/** The shipment behind a share link, without signing in. null: no such link. "busy": rate limited. */
async function load(token: string): Promise<PublicTracking | null | "busy"> {
  const h = await headers();
  const forwarded: Record<string, string> = {};
  const ip = h.get("x-forwarded-for") ?? h.get("x-real-ip");
  if (ip) forwarded["X-Forwarded-For"] = ip;
  const res = await fetch(`${API_URL}/v1/public/track/${encodeURIComponent(token)}`, { headers: forwarded, cache: "no-store" });
  if (res.status === 404) return null;
  if (res.status === 429) return "busy";
  if (!res.ok) throw new Error(`Tracking is unavailable right now (${res.status})`);
  return res.json() as Promise<PublicTracking>;
}

const place = (city: string, region: string) => [city, region].filter(Boolean).join(", ");

export default async function PublicTrackingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [data, tz] = await Promise.all([load(token), getTimeZone()]);

  if (data === null || data === "busy") {
    return (
      <Card>
        <PackageSearch size={36} className="text-muted" />
        <h1 className="mt-4 text-[22px] font-medium tracking-[-0.02em]">{data === "busy" ? "Too many requests" : "Link not found"}</h1>
        <p className="mt-2 text-[14px] text-ink-2">
          {data === "busy"
            ? "This page was refreshed a lot in a short time. Wait a few minutes and try again."
            : "This tracking link isn't valid. Check that you copied the whole link, or ask the sender for a new one."}
        </p>
      </Card>
    );
  }

  const s = data;
  const delivered = s.status === "delivered";
  const waiting = s.status === "booked" || s.status === "assigned";
  const pct = Math.round(s.progress * 100);
  const etaLabel = delivered ? "Delivered" : s.eta ? "Estimated arrival" : "Delivery window";
  const etaIso = s.eta ?? s.delivery_window_start;

  return (
    <div className="flex flex-col gap-4" style={brandStyle(s.brand_color)}>
      <Card>
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            {s.logo_version && (
              // eslint-disable-next-line @next/next/no-img-element -- the company's own logo, served by our route
              <img src={`/track/${token}/logo?v=${s.logo_version}`} alt={`${s.company} logo`} className="mb-3 h-10 max-w-[180px] object-contain object-left" />
            )}
            <p className="eyebrow truncate">{s.company}</p>
            <h1 className="num text-[22px] leading-7 font-medium tracking-[-0.02em]">Shipment {s.number}</h1>
          </div>
          <StatusPill status={s.status} risk_level="low" delay_minutes={0} />
        </div>

        <div className="mt-8 flex flex-col gap-1">
          <p className="eyebrow">{etaLabel}</p>
          <p className="num text-[40px] leading-none font-semibold tracking-[-0.02em]">{s.eta || delivered ? fmtTime(etaIso, tz) : fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}</p>
          <p className="num text-[14px] text-ink-2">{fmtDay(etaIso, tz)}</p>
        </div>

        <dl className="mt-6 grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1 rounded-3xl bg-panel p-4">
            <dt className="eyebrow">Delivery window</dt>
            <dd className="num text-[15px] font-medium">{fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}</dd>
            <dd className="num text-[12px] text-muted">{fmtDay(s.delivery_window_start, tz)}</dd>
          </div>
          <div className="flex flex-col gap-1 rounded-3xl bg-panel p-4">
            <dt className="eyebrow">Going to</dt>
            <dd className="truncate text-[15px] font-medium">{s.destination_city}</dd>
            <dd className="truncate text-[12px] text-muted">from {place(s.origin_city, s.origin_region)}</dd>
          </div>
        </dl>

        <div className="mt-6 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3 text-[12px] leading-4">
            <span className="flex min-w-0 items-center gap-1 text-ink-2">
              <MapPin size={12} className="shrink-0 text-muted" />
              <span className="truncate">{place(s.origin_city, s.origin_region)}</span>
            </span>
            <span className="flex min-w-0 items-center gap-1 text-ink-2">
              <MapPin size={12} className="shrink-0 text-muted" />
              <span className="truncate">{place(s.destination_city, s.destination_region)}</span>
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-panel-2" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Estimated progress">
            <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
          </div>
          <p className="flex items-center justify-between gap-3 text-[12px] leading-4 text-muted">
            <span>{waiting ? "Not picked up yet" : delivered ? "Delivered" : "Progress (estimated)"}</span>
            <span className="num">{pct}%</span>
          </p>
        </div>
      </Card>

      {s.temperature && (
        <Card>
          <h2 className="flex items-center gap-2 text-[15px] leading-5 font-medium">
            <Thermometer size={16} className="text-muted" /> Temperature
          </h2>
          <p className="mt-2 text-[13px] text-ink-2">
            {s.temperature.kept_in_range ? "Kept within " : "Required range "}
            <span className="num font-medium">{tempRange(s.temperature.min_c, s.temperature.max_c)}</span>
            {s.temperature.kept_in_range
              ? ` across ${s.temperature.readings} sensor readings.`
              : `: out of range for ${s.temperature.minutes_out_of_range} min in total across ${s.temperature.readings} readings. ${s.company} has been alerted.`}
          </p>
        </Card>
      )}

      {s.can_rate && (
        <Card>
          <DeliveryFeedback token={token} company={s.company} saved={s.feedback ?? null} />
        </Card>
      )}

      <Card>
        <h2 className="text-[15px] leading-5 font-medium">Latest updates</h2>
        {s.events.length ? (
          <ol className="relative mt-4 flex flex-col gap-4 pl-5">
            <span aria-hidden className="absolute top-1.5 bottom-1.5 left-[3px] w-px bg-line-strong" />
            {s.events.map((e, i) => (
              <li key={`${e.occurred_at}-${i}`} className="relative flex flex-col gap-0.5 text-[13px] leading-[18px]">
                <span aria-hidden className={`absolute top-1.5 -left-5 h-[7px] w-[7px] rounded-full ${i === 0 ? "bg-brand ring-3 ring-brand-100" : "bg-line-strong"}`} />
                <span className={i === 0 ? "font-medium" : "text-ink-2"}>{e.description}</span>
                <span className="num text-[12px] text-muted">
                  {fmtTime(e.occurred_at, tz)} · {fmtDay(e.occurred_at, tz)}
                  {e.city ? ` · ${e.city}` : ""}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-2 text-[13px] text-muted">No updates yet.</p>
        )}
      </Card>

      <p className="px-2 text-center text-[12px] leading-4 text-muted">
        Times are in your time zone ({tz}). Progress is estimated from the schedule, not live GPS.
      </p>
    </div>
  );
}
