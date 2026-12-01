import clsx from "clsx";
import { ChevronRight, Phone, Sparkles } from "lucide-react";
import Link from "next/link";

import { RunButton } from "@/app/(app)/agents/RunButton";
import { MapView, type MapLine, type MapPoint } from "@/components/MapView";
import { AgentLabel, ButtonLink, Card, Delta, Eyebrow, Panel, Pill, StatusPill, type Tone } from "@/components/ui";
import type { AuditItem, HomeBrief, HomeComplianceItem, HomeDayOnTime, HomeFeatured } from "@/lib/api";
import { fmtDateWith, fmtInt, fmtTime, fmtWindow, timeAgo } from "@/lib/format";
import { CITY_COORDS, alongPath } from "@/lib/geo";
import { suggestionKind } from "@/lib/home";
import { roadPaths } from "@/lib/routing";

/* ---------- KPI strip ---------- */

export type KpiCompare = { chip?: string; tone?: Tone; text: string };

export function Kpi({ label, value, note, compare, href }: { label: string; value: string; note: string; compare?: KpiCompare; href?: string }) {
  const body = (
    <>
      <Eyebrow>{label}</Eyebrow>
      <div className="mt-2 flex items-center gap-2.5">
        <span className="num text-[32px] leading-none font-normal tracking-[-0.03em]">{value}</span>
        {compare?.chip && <Delta tone={compare.tone ?? "neutral"}>{compare.chip}</Delta>}
      </div>
      <p className="mt-2.5 truncate text-[12.5px] text-ink-2" title={note}>
        {note}
      </p>
      {compare && (
        <p className="truncate text-[12px] text-muted" title={compare.text}>
          {compare.text}
        </p>
      )}
    </>
  );
  const cls = "block min-w-0 rounded-2xl p-1 xl:rounded-none xl:border-l xl:border-line xl:pl-6 xl:first:border-l-0 xl:first:pl-1";
  return href ? (
    <Link href={href} className={clsx(cls, "group hover:[&_.eyebrow]:text-brand")}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/* ---------- Hero: the flagged shipment ---------- */

function Chip({ k, v, sub, icon }: { k: string; v: string; sub: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <Card className="min-w-0 px-4 py-3.5">
      <Eyebrow>{k}</Eyebrow>
      <p className="mt-1.5 truncate text-[14px] font-medium">{v}</p>
      <p className="flex items-center gap-1.5 truncate text-[12px] text-muted">
        {icon}
        {sub}
      </p>
    </Card>
  );
}

/** "Status: in_transit" / "out_for_delivery" → "In transit" / "Out for delivery". */
function readable(text: string) {
  const raw = text.replace(/^Status:\s*/i, "");
  if (!/^[a-z]+(_[a-z]+)*$/.test(raw)) return text;
  const words = raw.replaceAll("_", " ");
  return words[0]!.toUpperCase() + words.slice(1);
}

/** The lane on real roads, with the truck at its estimated position. Null when a city isn't
 * on the map. */
async function routeMap(f: HomeFeatured): Promise<{ points: MapPoint[]; lines: MapLine[] } | null> {
  const s = f.shipment;
  const a = CITY_COORDS[s.origin_city];
  const b = CITY_COORDS[s.destination_city];
  if (!a || !b) return null;
  const [road] = await roadPaths([[a, b]]);
  const path = road ?? [a, b];
  const late = s.delay_minutes > 0;
  const points: MapPoint[] = [
    { lng: a[0], lat: a[1], kind: "depot" },
    { lng: b[0], lat: b[1], kind: "stop" },
  ];
  if (f.progress !== null && f.progress !== undefined && s.status !== "delivered") {
    const [lng, lat] = alongPath(path, Math.min(Math.max(f.progress, 0), 1));
    points.push({ lng, lat, kind: late ? "alert" : "vehicle" });
  }
  return { points, lines: [{ coords: path, color: late ? "#d92d20" : "#5b3cf2", width: 4 }] };
}

export async function FlaggedShipment({ f, tz }: { f: HomeFeatured; tz: string }) {
  const s = f.shipment;
  const delay = s.delay_minutes || 0;
  const late = delay > 0;
  const pct = f.progress !== null && f.progress !== undefined ? Math.round(f.progress * 100) : null;
  const route = await routeMap(f);
  const updates = [...(s.events ?? [])].sort((x, y) => y.occurred_at.localeCompare(x.occurred_at)).slice(0, 5);
  const vehicleSub = [
    f.vehicle_fuel_pct !== null && f.vehicle_fuel_pct !== undefined ? `Fuel ${f.vehicle_fuel_pct}% (last reported)` : null,
    f.vehicle_odometer_mi !== null && f.vehicle_odometer_mi !== undefined ? `${fmtInt(f.vehicle_odometer_mi)} mi` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Panel className="col-span-12 flex flex-col p-7 xl:col-span-8">
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="min-w-0">
          {f.flagged_by ? (
            <AgentLabel>
              {f.flagged_by} flagged · {timeAgo(f.flagged_at, tz) === "Now" ? "just now" : timeAgo(f.flagged_at, tz)}
            </AgentLabel>
          ) : (
            <Eyebrow>Most urgent · {s.risk_level} risk</Eyebrow>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <h2 className="text-[22px] font-normal tracking-[-0.02em]">
              {s.origin_city} → {s.destination_city}
            </h2>
            <StatusPill {...s} />
          </div>
          <p className="mt-1 truncate text-[13px] text-muted">
            <span className="font-mono">{s.number}</span> · {s.customer_name}
            {f.flag_title ? ` · ${f.flag_title}` : ""}
          </p>
        </div>
        <div className="flex gap-9 text-right">
          <div>
            <Eyebrow>Window</Eyebrow>
            <p className="num mt-1.5 text-[24px] tracking-[-0.02em] font-light">{fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}</p>
          </div>
          <div>
            <Eyebrow>ETA</Eyebrow>
            <p className={clsx("num mt-1.5 text-[24px] tracking-[-0.02em]", late && "text-bad")}>{s.eta ? fmtTime(s.eta, tz) : "—"}</p>
            {late ? <p className="text-[12px] text-bad">+{delay} min vs plan</p> : <p className="text-[12px] text-muted">On plan</p>}
          </div>
        </div>
      </div>

      <div className="mt-7 rounded-2xl bg-white p-5 shadow-card">
        <div className="flex items-start justify-between gap-4 text-[12.5px]">
          <div className="min-w-0">
            <p className="truncate font-medium">{s.origin_city}</p>
            <p className="num text-muted">{f.departed_at ? `Left ${fmtTime(f.departed_at, tz)}` : `Pickup ${fmtWindow(s.pickup_window_start, s.pickup_window_end, tz)}`}</p>
          </div>
          <div className="min-w-0 text-right">
            <p className="truncate font-medium">{s.destination_city}</p>
            <p className={clsx("num", late ? "text-bad" : "text-muted")}>ETA {s.eta ? fmtTime(s.eta, tz) : "—"}</p>
          </div>
        </div>
        <div className="relative mt-3 h-2 rounded-full bg-panel-2" role="img" aria-label={pct === null ? "Not picked up yet" : `Estimated ${pct}% of the way`}>
          {pct !== null && (
            <>
              <div className={clsx("absolute inset-y-0 left-0 rounded-full", late ? "bg-bad" : "bg-brand")} style={{ width: `${pct}%` }} />
              <span
                className={clsx("absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white shadow-card", late ? "bg-bad" : "bg-brand")}
                style={{ left: `${pct}%` }}
              />
            </>
          )}
        </div>
        <p className="mt-2.5 text-[12px] text-muted">
          {pct === null
            ? "Not picked up yet"
            : `Estimated position: ${pct}% of the time between pickup and ETA has passed${late ? " · running late" : ""}`}
        </p>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Chip
          k="Driver"
          v={s.driver_name || "Unassigned"}
          icon={f.driver_phone ? <Phone size={12} /> : undefined}
          sub={f.driver_phone ? <a href={`tel:${f.driver_phone}`} className="hover:text-brand">{f.driver_phone}</a> : "No phone on file"}
        />
        <Chip k="Vehicle" v={f.vehicle_code || s.vehicle_label || "—"} sub={vehicleSub || "No vehicle record"} />
        <Chip k="Load" v={`${s.pallets} pallets`} sub={`${fmtInt(s.weight_lb)} lb · ${s.commodity || "—"}`} />
        <Chip k="Equipment" v={s.equipment || "—"} sub={s.status_note || s.route_label || "—"} />
      </div>

      {/* Route and latest updates fill the card's height beside the (taller) brief panel. */}
      <div className="mt-4 grid min-h-[220px] flex-1 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div className="relative min-h-[220px] overflow-hidden rounded-2xl bg-white shadow-card">
          {route ? (
            <MapView className="absolute inset-0" points={route.points} lines={route.lines} padding={{ top: 56, bottom: 30, left: 30, right: 30 }} controls={false} />
          ) : (
            <p className="flex h-full items-center justify-center p-6 text-center text-[12.5px] text-muted">No map for this lane: one of the cities isn&apos;t on the map yet.</p>
          )}
          <span className="absolute top-3 left-3 rounded-full bg-white px-3 py-1.5 text-[12px] font-medium shadow-card">
            {s.route_label || `${s.origin_city} → ${s.destination_city}`}
            {s.distance_mi ? <span className="font-normal text-muted"> · {s.distance_mi} mi</span> : null}
          </span>
        </div>
        <div className="flex min-h-0 flex-col rounded-2xl bg-white p-5 shadow-card">
          <div className="mb-3 flex items-center justify-between">
            <Eyebrow>Latest updates</Eyebrow>
            <Link href={`/shipments/${s.id}`} className="text-[12px] font-medium text-brand">
              Full history →
            </Link>
          </div>
          <ol className="min-h-0 flex-1 space-y-3 overflow-y-auto">
            {updates.map((e, i) => (
              <li key={e.id} className="flex gap-3">
                <span className="flex flex-col items-center pt-1">
                  <span className={clsx("h-2.5 w-2.5 rounded-full", i === 0 ? (late ? "bg-bad" : "bg-brand") : "bg-line-strong")} />
                  {i < updates.length - 1 && <span className="mt-1 w-px flex-1 bg-line" />}
                </span>
                <span className="min-w-0 flex-1 pb-1 leading-tight">
                  <span className="block truncate text-[13px] font-medium">{readable(e.description || e.status)}</span>
                  <span className="num block truncate text-[12px] text-muted">
                    {[e.location, `${fmtDateWith(e.occurred_at, tz, { month: "short", day: "numeric" })} ${fmtTime(e.occurred_at, tz)}`].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </li>
            ))}
            {updates.length === 0 && <li className="text-[12.5px] text-muted">No tracking updates yet.</li>}
          </ol>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap gap-3">
        <ButtonLink href={`/shipments/${s.id}`} variant="primary" size="sm">
          Open shipment
        </ButtonLink>
        <ButtonLink href={`/dispatch?selected=${s.id}`} size="sm">
          View in dispatch
        </ButtonLink>
        <ButtonLink href="/shipments?view=at_risk" variant="ghost" size="sm">
          All at-risk shipments
        </ButtonLink>
      </div>
    </Panel>
  );
}

export function NoFlaggedShipment() {
  return (
    <Panel className="col-span-12 flex flex-col items-center justify-center gap-3 p-10 text-center xl:col-span-8">
      <p className="text-[16px] font-medium">Nothing at risk right now</p>
      <p className="max-w-md text-[13px] text-muted">Every active load is on plan. When one may miss its window, it shows up here with its route, driver and truck.</p>
      <ButtonLink href="/shipments" size="sm">
        All shipments
      </ButtonLink>
    </Panel>
  );
}

/* ---------- Operations brief ---------- */

export function OperationsBrief({ b, tz, canRun }: { b: HomeBrief; tz: string; canRun: boolean }) {
  const proposed = b.suggestions;
  return (
    <section className="col-span-12 flex flex-col rounded-3xl bg-brand-50 p-7 xl:col-span-4">
      <AgentLabel>Operations brief</AgentLabel>
      <p className="mt-4 text-[17px] leading-snug tracking-[-0.01em]">{b.headline}</p>

      <Eyebrow className="mt-6">Why · contributing causes</Eyebrow>
      {b.causes.length === 0 ? (
        <p className="mt-2 text-[12.5px] text-muted">Nothing is holding loads back right now.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {b.causes.map((c) => (
            <li key={`${c.kind}:${c.label}`}>
              <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
                <span className="min-w-0 truncate" title={c.label}>
                  {c.label}
                </span>
                <span className="num shrink-0 text-muted">
                  {c.loads} · {Math.round(c.share * 100)}%
                </span>
              </div>
              <div className="mt-1.5 h-1.5 rounded-full bg-brand-100">
                <div className="h-full rounded-full bg-brand" style={{ width: `${Math.max(4, Math.round(c.share * 100))}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}

      <Eyebrow className="mt-6">Proposed · needs your approval</Eyebrow>
      {proposed.length === 0 ? (
        <p className="mt-2 text-[12.5px] text-muted">No open recommendations from the agents.</p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {proposed.map((g) => {
            const k = suggestionKind(g.kind);
            return (
              <li key={`${g.agent}:${g.kind}`}>
                <Link href={k.href} className="flex items-center gap-3 rounded-xl bg-white px-3.5 py-2.5 text-[13px] hover:shadow-card">
                  <span className="num flex h-7 min-w-7 items-center justify-center rounded-full bg-brand-100 px-1.5 text-[12px] font-semibold text-brand">{g.count}</span>
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block truncate font-medium">{k.label(g.count)}</span>
                    <span className="block truncate text-[12px] text-muted">
                      {g.agent_label}
                      {g.needs_approval ? "" : " · for information"}
                    </span>
                  </span>
                  <ChevronRight size={15} className="shrink-0 text-muted" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      <div className="mt-auto pt-6">
        <div className="flex flex-wrap items-center gap-2">
          <ButtonLink href="/agents" variant="primary" size="sm">
            <Sparkles size={14} /> Review recommendations
          </ButtonLink>
          {canRun && <RunButton size="sm" label="Run now" />}
        </div>
        <p className="mt-3 text-[12px] text-muted">
          {b.last_run_at ? `Last run ${fmtDateWith(b.last_run_at, tz, { hour: "numeric", minute: "2-digit" })} · ${timeAgo(b.last_run_at, tz)}` : "Agents haven't run yet"}
          {b.engine ? ` · ${b.engine === "llm" ? "LLM" : "Rules"}` : ""}
        </p>
      </div>
    </section>
  );
}

/* ---------- Bottom row ---------- */

export type TodayItem = { label: string; count: number; note: string; href: string; tone?: "bad" | "warn" };

export function NeedsYouToday({ items, className }: { items: TodayItem[]; className?: string }) {
  const shown = items.filter((i) => i.count > 0);
  return (
    <Panel className={clsx("p-6", className)}>
      <p className="text-[15px] font-medium">Needs you today</p>
      {shown.length === 0 ? (
        <p className="mt-4 rounded-xl bg-white px-4 py-6 text-center text-[13px] text-muted">You&apos;re all caught up.</p>
      ) : (
        <ul className="mt-4 space-y-2">
          {shown.map((i) => (
            <li key={i.label}>
              <Link href={i.href} className="flex items-center gap-3 rounded-xl bg-white px-4 py-2.5 text-[13px] hover:shadow-card">
                <span className={clsx("num w-8 text-[17px]", i.tone === "bad" ? "text-bad" : i.tone === "warn" ? "text-warn" : "")}>{i.count}</span>
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate font-medium">{i.label}</span>
                  <span className="block truncate text-[12px] text-muted">{i.note}</span>
                </span>
                <ChevronRight size={15} className="shrink-0 text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Sparkline({ series }: { series: HomeDayOnTime[] }) {
  const W = 260;
  const H = 64;
  const pad = 6;
  const rates = series.map((p) => p.rate).filter((r): r is number => r !== null && r !== undefined);
  if (rates.length === 0) {
    return <p className="mt-2 text-[12px] text-muted">No deliveries in the last 7 days.</p>;
  }
  const lo = Math.min(0.8, Math.floor(Math.min(...rates) * 10) / 10);
  const x = (i: number) => pad + (i / Math.max(1, series.length - 1)) * (W - pad * 2);
  const y = (r: number) => pad + (1 - (r - lo) / (1 - lo || 1)) * (H - pad * 2);
  // Break the line on days without deliveries rather than drawing through them.
  const segments: string[] = [];
  let current = "";
  series.forEach((p, i) => {
    if (p.rate === null || p.rate === undefined) {
      if (current) segments.push(current);
      current = "";
      return;
    }
    current += `${current ? "L" : "M"}${x(i).toFixed(1)},${y(p.rate).toFixed(1)}`;
  });
  if (current) segments.push(current);
  return (
    <div className="mt-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-16 w-full" role="img" aria-label="On-time rate for each of the last 7 days">
        <line x1={pad} x2={W - pad} y1={y(1)} y2={y(1)} stroke="var(--color-line-strong)" strokeDasharray="3 3" />
        {segments.map((d) => (
          <path key={d} d={d} fill="none" stroke="var(--color-brand)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {series.map((p, i) =>
          p.rate === null || p.rate === undefined ? null : (
            <circle key={p.day} cx={x(i)} cy={y(p.rate)} r={i === series.length - 1 ? 3.5 : 2.5} fill={p.rate < 0.9 ? "var(--color-bad)" : "var(--color-brand)"}>
              <title>{`${fmtDateWith(`${p.day}T12:00:00Z`, "UTC", { weekday: "short", month: "short", day: "numeric" })}: ${Math.round(p.rate * 100)}% of ${p.delivered}`}</title>
            </circle>
          ),
        )}
      </svg>
      <div className="flex justify-between text-[11px] text-faint">
        <span>{fmtDateWith(`${series[0]!.day}T12:00:00Z`, "UTC", { weekday: "short" })}</span>
        <span>{Math.round(lo * 100)}–100%</span>
        <span>Today</span>
      </div>
    </div>
  );
}

export function TodaysDeliveries({
  due,
  delivered,
  onTime,
  rate,
  series,
  className,
}: {
  due: number;
  delivered: number;
  onTime: number;
  rate: number | null | undefined;
  series: HomeDayOnTime[];
  className?: string;
}) {
  const week = series.reduce((a, p) => [a[0]! + p.delivered, a[1]! + p.on_time], [0, 0]);
  return (
    <Panel className={clsx("p-6", className)}>
      <div className="flex items-baseline justify-between">
        <p className="text-[15px] font-medium">Today&apos;s deliveries</p>
        <Link href="/analytics" className="text-[12px] font-medium text-brand">
          Analytics →
        </Link>
      </div>
      {due === 0 ? (
        <p className="mt-4 rounded-xl bg-white px-4 py-4 text-center text-[13px] text-muted">No deliveries are due today.</p>
      ) : (
        <div className="mt-4 grid grid-cols-3 gap-2">
          {[
            { k: "Due", v: fmtInt(due) },
            { k: "Delivered", v: fmtInt(delivered) },
            { k: "On time", v: rate === null || rate === undefined ? "—" : `${Math.round(rate * 100)}%`, sub: delivered ? `${onTime} of ${delivered}` : "none yet" },
          ].map((t) => (
            <div key={t.k} className="rounded-xl bg-white px-3 py-2.5">
              <p className="text-[11.5px] text-muted">{t.k}</p>
              <p className="num text-[20px] tracking-[-0.02em]">{t.v}</p>
              {t.sub && <p className="text-[11px] text-muted">{t.sub}</p>}
            </div>
          ))}
        </div>
      )}
      <div className="mt-5 flex items-baseline justify-between">
        <Eyebrow>On time · last 7 days</Eyebrow>
        {week[0] ? (
          <span className="num text-[12px] text-muted">
            {Math.round((week[1]! / week[0]!) * 100)}% of {fmtInt(week[0]!)}
          </span>
        ) : null}
      </div>
      <Sparkline series={series} />
    </Panel>
  );
}

const DOC_TONE = (days: number): { tone: Tone; text: string } =>
  days < 0
    ? { tone: "bad", text: `${Math.abs(days)} d overdue` }
    : days === 0
      ? { tone: "bad", text: "Today" }
      : days <= 7
        ? { tone: "warn", text: `in ${days} d` }
        : { tone: "neutral", text: `in ${days} d` };

export function ExpiringSoon({ items, className }: { items: HomeComplianceItem[]; className?: string }) {
  const shown = items.slice(0, 6);
  return (
    <Panel className={clsx("p-6", className)}>
      <div className="flex items-baseline justify-between">
        <p className="text-[15px] font-medium">Expiring soon</p>
        <span className="text-[12px] text-muted">Next 30 days</span>
      </div>
      {shown.length === 0 ? (
        <p className="mt-4 rounded-xl bg-white px-4 py-6 text-center text-[13px] text-muted">
          No licences, medical cards, registrations, insurance or inspections due.
        </p>
      ) : (
        <ul className="mt-4 space-y-2">
          {shown.map((c) => {
            const t = DOC_TONE(c.days_left);
            return (
              <li key={`${c.entity_id}:${c.document}`}>
                <Link href={c.href} className="flex items-center gap-3 rounded-xl bg-white px-4 py-2.5 text-[13px] hover:shadow-card">
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block truncate font-medium">{c.name}</span>
                    <span className="block truncate text-[12px] text-muted">
                      {c.document} · {c.days_left < 0 ? "was due" : "due"} {fmtDateWith(`${c.due_on}T12:00:00Z`, "UTC", { month: "short", day: "numeric" })}
                    </span>
                  </span>
                  <Pill tone={t.tone}>{t.text}</Pill>
                </Link>
              </li>
            );
          })}
          {items.length > shown.length && (
            <li>
              <Link href="/exceptions" className="block px-1 pt-1 text-[12px] font-medium text-brand">
                {items.length - shown.length} more →
              </Link>
            </li>
          )}
        </ul>
      )}
    </Panel>
  );
}

export function RecentActivity({ items, tz, className }: { items: AuditItem[] | null; tz: string; className?: string }) {
  return (
    <Panel className={clsx("p-6", className)}>
      <div className="flex items-baseline justify-between">
        <p className="text-[15px] font-medium">Recent activity</p>
        <Link href="/settings/audit" className="text-[12px] font-medium text-brand">
          Audit log →
        </Link>
      </div>
      {items === null ? (
        <p className="mt-4 rounded-xl bg-white px-4 py-6 text-center text-[13px] text-muted">Activity couldn&apos;t load.</p>
      ) : items.length === 0 ? (
        <p className="mt-4 rounded-xl bg-white px-4 py-6 text-center text-[13px] text-muted">No activity in the last 30 days.</p>
      ) : (
        <ol className="mt-4 space-y-3">
          {items.map((i) => (
            <li key={i.id} className="flex gap-3 text-[12.5px]">
              <span className={clsx("mt-1.5 h-2 w-2 shrink-0 rounded-full", i.actor_kind === "agent" ? "bg-brand" : i.actor_kind === "person" ? "bg-ink" : "bg-faint")} />
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block truncate">
                  <span className="font-medium">{i.actor_name}</span> <span className="text-ink-2">· {i.action}</span>
                </span>
                <span className="block truncate text-[12px] text-muted" title={i.target}>
                  {i.target ? `${i.target} · ` : ""}
                  {timeAgo(i.at, tz)}
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
