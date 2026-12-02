import { VehiclePhoto } from "@/components/tracking/TruckArt";
import clsx from "clsx";
import {
  BarChart3,
  CalendarClock,
  Check,
  ChevronRight,
  FileText,
  Mail,
  Newspaper,
  Siren,
  Sparkles,
  Truck,
  UserPlus,
  Waypoints,
  Wrench,
} from "lucide-react";
import Link from "next/link";

import { RunAgentsIcon } from "@/components/home/RunAgentsIcon";
import {
  AgentOrb,
  Avatar,
  ButtonLink,
  Eyebrow,
  Panel,
  Pill,
  StatusPill,
  type Tone,
} from "@/components/ui";
import type {
  AuditItem,
  HomeBrief,
  HomeComplianceItem,
  HomeDayOnTime,
  HomeFeatured,
} from "@/lib/api";
import { fmtDateWith, fmtInt, fmtTime, fmtWindow, timeAgo } from "@/lib/format";
import { suggestionKind } from "@/lib/home";

/* ---------- KPI strip ---------- */

export type KpiCompare = {
  chip?: string;
  tone?: Tone;
  title?: string;
  text: string;
};

const CHIP: Record<Tone, string> = {
  neutral: "bg-panel-2 text-ink-2",
  brand: "bg-brand-50 text-brand",
  brandSolid: "bg-brand text-white",
  ok: "bg-lime text-ink",
  warn: "bg-warn-bg text-warn",
  bad: "bg-bad-bg text-bad",
  lime: "bg-lime text-ink",
  dark: "bg-ink text-white",
};

/** One KPI: eyebrow label, big light number, a small delta chip and one context line. */
export function Kpi({
  label,
  value,
  compare,
  href,
}: {
  label: string;
  value: string;
  compare: KpiCompare;
  href?: string;
}) {
  const body = (
    <>
      <p className="eyebrow truncate">{label}</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="num text-[36px] leading-[40px] font-light tracking-[-0.04em]">
          {value}
        </span>
        {compare.chip && (
          <span
            title={compare.title}
            className={clsx(
              "num inline-flex h-6 shrink-0 items-center rounded-full px-2 text-[12px] font-medium whitespace-nowrap",
              CHIP[compare.tone ?? "neutral"],
            )}
          >
            {compare.chip}
          </span>
        )}
      </div>
      <p className="truncate text-[12px] text-muted" title={compare.text}>
        {compare.text}
      </p>
    </>
  );
  const cls = "flex min-w-0 flex-col gap-2 xl:shrink-0";
  return href ? (
    <Link
      href={href}
      className={clsx(cls, "group hover:[&_.eyebrow]:text-brand")}
    >
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** Six KPIs in one row on wide screens, with thin dividers between them. */
export function KpiStrip({ children }: { children: React.ReactNode[] }) {
  return (
    <section className="grid grid-cols-2 gap-x-6 gap-y-5 md:grid-cols-3 xl:flex xl:items-center xl:justify-between xl:gap-6">
      {children.map((c, i) => (
        <div key={i} className="contents">
          {i > 0 && (
            <span
              aria-hidden
              className="hidden h-[60px] w-px bg-line xl:block"
            />
          )}
          {c}
        </div>
      ))}
    </section>
  );
}

/* ---------- Hero: the flagged shipment ---------- */

/** Flat side-view tractor-trailer: an illustration, not a picture of this particular truck. */
function TruckArt() {
  return (
    <svg
      viewBox="0 0 420 170"
      className="h-auto w-full max-w-[260px] @4xl:max-w-[500px]"
      aria-hidden
    >
      <ellipse
        cx="215"
        cy="152"
        rx="200"
        ry="10"
        fill="#0e0e12"
        opacity="0.08"
      />
      {/* Trailer */}
      <rect
        x="128"
        y="14"
        width="282"
        height="112"
        rx="5"
        fill="#ecebe6"
        stroke="#dcdbd4"
      />
      <rect x="128" y="14" width="282" height="10" rx="5" fill="#f6f5f1" />
      {[184, 240, 296, 352].map((x) => (
        <line
          key={x}
          x1={x}
          x2={x}
          y1="26"
          y2="122"
          stroke="#dcdbd4"
          strokeWidth="1"
        />
      ))}
      <rect x="128" y="124" width="282" height="8" fill="#2c2c32" />
      <rect x="300" y="132" width="96" height="6" rx="2" fill="#3a3a41" />
      {/* Cab */}
      <path
        d="M20 132 V86 Q20 66 34 58 L52 30 Q56 24 64 24 H112 Q120 24 120 32 V132 Z"
        fill="#f4f3ef"
        stroke="#dcdbd4"
      />
      <path d="M36 62 L56 34 H88 V62 Z" fill="#2b2b31" />
      <rect x="94" y="34" width="18" height="28" rx="2" fill="#2b2b31" />
      <rect x="12" y="104" width="14" height="28" rx="3" fill="#2b2b31" />
      <rect x="20" y="78" width="8" height="8" rx="2" fill="#f2c94c" />
      <rect x="64" y="108" width="40" height="14" rx="3" fill="#c9c8c1" />
      <line x1="92" x2="92" y1="70" y2="100" stroke="#dcdbd4" />
      {/* Wheels */}
      {[50, 102, 318, 352, 386].map((x) => (
        <g key={x}>
          <circle cx={x} cy="134" r="16" fill="#16161a" />
          <circle cx={x} cy="134" r="6.5" fill="#8a8a91" />
        </g>
      ))}
    </svg>
  );
}

/** A white callout beside the truck, with a leader line pointing at it. */
function Callout({
  label,
  value,
  sub,
  side,
  avatar,
}: {
  label?: string;
  value: string;
  sub?: string;
  side: "left" | "right";
  avatar?: string;
}) {
  return (
    <div
      className={clsx(
        "flex items-center",
        side === "left" ? "flex-row" : "flex-row-reverse",
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5 rounded-2xl bg-white px-3 py-2 shadow-card">
        {avatar && <Avatar name={avatar} size={28} />}
        <dl className="min-w-0 leading-tight">
          {label && <dt className="eyebrow">{label}</dt>}
          <dd
            className={clsx(
              "truncate text-[13px]",
              label ? "mt-0.5 font-semibold" : "font-medium",
            )}
          >
            {value}
          </dd>
          {sub && <dd className="truncate text-[12px] text-muted">{sub}</dd>}
        </dl>
      </div>
      <span aria-hidden className="hidden h-px w-8 bg-ink/25 @4xl:block" />
      <span
        aria-hidden
        className="hidden h-2 w-2 shrink-0 rounded-full bg-ink @4xl:block"
      />
    </div>
  );
}

/** Origin → truck → destination, at the estimated share of the trip that's done. */
function RouteProgress({ f, tz }: { f: HomeFeatured; tz: string }) {
  const s = f.shipment;
  const late = s.delay_minutes > 0;
  const pct =
    f.progress !== null && f.progress !== undefined && s.status !== "delivered"
      ? Math.min(Math.max(f.progress, 0), 1) * 100
      : null;
  const done = s.status === "delivered" ? 100 : (pct ?? 0);
  const marker = f.flag_title || (late ? `+${s.delay_minutes} min late` : "");
  return (
    <div
      className="relative w-full max-w-[720px] pt-9"
      role="img"
      aria-label={
        pct === null
          ? "Not picked up yet"
          : `Estimated ${Math.round(pct)}% of the way`
      }
    >
      <div className="relative mx-[5px] h-[3px] rounded-full bg-[#d6d6d2]">
        <span
          className="absolute inset-y-0 left-0 rounded-full bg-ink"
          style={{ width: `${done}%` }}
        />
        <span className="absolute top-1/2 -left-[5px] h-2.5 w-2.5 -translate-y-1/2 rounded-full bg-ink" />
        <span
          className={clsx(
            "absolute top-1/2 -right-[6px] h-3 w-3 -translate-y-1/2 rounded-full border-[2.5px] bg-white",
            done >= 100 ? "border-ink" : "border-ink",
          )}
        />
        {pct !== null && (
          <span
            className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${pct}%` }}
          >
            <span
              className={clsx(
                "flex h-[46px] w-[46px] items-center justify-center rounded-full",
                late ? "bg-bad/20" : "bg-ink/15",
              )}
            >
              <span
                className={clsx(
                  "flex h-[30px] w-[30px] items-center justify-center rounded-full border-[2.5px] border-white text-white",
                  late ? "bg-bad" : "bg-ink",
                )}
              >
                <Truck size={14} />
              </span>
            </span>
          </span>
        )}
        {pct !== null && marker && (
          <span
            className={clsx(
              "num absolute -top-[46px] flex max-w-[260px] items-center gap-1.5 truncate rounded-full bg-white px-2.5 py-1 text-[12px] font-medium shadow-card",
              pct > 70
                ? "-translate-x-full"
                : pct > 30
                  ? "-translate-x-1/2"
                  : "",
              late ? "text-bad" : "text-ink",
            )}
            style={{ left: `${pct}%` }}
            title={marker}
          >
            {marker}
          </span>
        )}
      </div>
      <div className="mt-5 flex items-start justify-between gap-4 text-[12px] font-medium">
        <div className="min-w-0">
          <p className="truncate">{s.origin_name || s.origin_city}</p>
          <p className="num text-muted">
            {f.departed_at
              ? `Left ${fmtTime(f.departed_at, tz)}`
              : `Pickup ${fmtWindow(s.pickup_window_start, s.pickup_window_end, tz)}`}
          </p>
        </div>
        <div className="min-w-0 text-right">
          <p className="truncate">{s.destination_name || s.destination_city}</p>
          <p className={clsx("num", late ? "text-warn" : "text-muted")}>
            {s.status === "delivered"
              ? "Delivered"
              : `ETA ${s.eta ? fmtTime(s.eta, tz) : "—"}`}
          </p>
        </div>
      </div>
    </div>
  );
}

const HERO =
  "flex min-w-0 flex-col gap-2 overflow-clip rounded-3xl bg-panel px-6 pt-6 pb-5 xl:flex-1";

export function FlaggedShipment({ f, tz }: { f: HomeFeatured; tz: string }) {
  const s = f.shipment;
  const delay = s.delay_minutes || 0;
  const late = delay > 0;
  const ago = timeAgo(f.flagged_at, tz);
  const vehicle = f.vehicle_code || s.vehicle_label;
  const fuel = [
    f.vehicle_fuel_pct !== null && f.vehicle_fuel_pct !== undefined
      ? `${f.vehicle_fuel_pct}%`
      : null,
    f.vehicle_odometer_mi !== null && f.vehicle_odometer_mi !== undefined
      ? `${fmtInt(f.vehicle_odometer_mi)} mi`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <section className={HERO}>
      <div className="flex items-start justify-between gap-x-6">
        <div className="min-w-0">
          <span className="inline-flex h-7 items-center gap-2 rounded-full bg-white pr-3 pl-1 text-[11px] font-medium tracking-[0.055em] text-brand uppercase">
            {f.flagged_by ? (
              <>
                <AgentOrb size={20} />
                {f.flagged_by} flagged · {ago === "Now" ? "just now" : ago}
              </>
            ) : (
              <span className="pl-2 text-muted">
                Most urgent · {s.risk_level} risk
              </span>
            )}
          </span>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Link
              href={`/shipments/${s.id}`}
              className="text-[22px] leading-7 font-light tracking-[-0.02em] hover:text-brand"
            >
              {s.origin_city} → {s.destination_city}
            </Link>
            <StatusPill {...s} />
          </div>
          <p className="mt-2 truncate text-[12px] font-medium text-muted">
            <span className="font-mono">{s.number}</span> · {s.customer_name} ·{" "}
            {s.pallets} pallets
          </p>
        </div>
        <div className="flex shrink-0 gap-6 text-right">
          <div>
            <p className="eyebrow">Window</p>
            <p className="num mt-1 text-[24px] leading-7 tracking-[-0.02em]">
              {fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}
            </p>
          </div>
          <div>
            <p className="eyebrow">ETA now</p>
            <p
              className={clsx(
                "num mt-1 text-[24px] leading-7 tracking-[-0.02em]",
                late && "text-bad",
              )}
            >
              {s.eta ? fmtTime(s.eta, tz) : "—"}
            </p>
            <p
              className={clsx(
                "num mt-1 text-[12px] font-medium",
                late ? "text-bad" : "text-muted",
              )}
            >
              {late ? `+${delay} min vs plan` : "On plan"}
            </p>
          </div>
        </div>
      </div>

      {/* Truck with the facts we actually hold about this load: no live telemetry is shown. */}
      <div className="@container flex flex-1 flex-col justify-center py-2">
        <div className="grid grid-cols-2 items-center gap-3 @4xl:grid-cols-[minmax(0,1fr)_minmax(220px,500px)_minmax(0,1fr)]">
          <div className="order-2 flex min-w-0 flex-col items-end gap-3 @4xl:order-1">
            <Callout
              side="left"
              avatar={s.driver_name || undefined}
              value={s.driver_name || "No driver assigned"}
              sub={
                [vehicle, f.driver_phone].filter(Boolean).join(" · ") ||
                undefined
              }
            />
            {fuel && (
              <Callout
                side="left"
                label="Fuel · odometer"
                value={fuel}
                sub="Last reported"
              />
            )}
          </div>
          <div className="order-1 col-span-2 flex justify-center @4xl:order-2 @4xl:col-span-1">
            {f.vehicle_id && f.vehicle_photo_version ? (
              <VehiclePhoto
                id={f.vehicle_id}
                version={f.vehicle_photo_version}
                label={f.vehicle_code || "the truck"}
                className="h-[190px] w-full max-w-[500px] rounded-2xl object-contain @4xl:h-[230px]"
              />
            ) : (
              <TruckArt />
            )}
          </div>
          <div className="order-3 flex min-w-0 flex-col items-start gap-3">
            {s.equipment && (
              <Callout
                side="right"
                label="Equipment"
                value={s.equipment}
                sub={s.route_label || undefined}
              />
            )}
            <Callout
              side="right"
              label="Load"
              value={`${s.pallets} pallets · ${fmtInt(s.weight_lb)} lb`}
              sub={s.commodity || undefined}
            />
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
        <RouteProgress f={f} tz={tz} />
        <div className="flex items-center gap-4 text-[12px] font-medium">
          <Link
            href={`/dispatch?selected=${s.id}`}
            className="text-ink-2 hover:text-brand"
          >
            View in dispatch
          </Link>
          <Link href={`/shipments/${s.id}`} className="text-brand">
            Open shipment →
          </Link>
        </div>
      </div>
    </section>
  );
}

export function NoFlaggedShipment() {
  return (
    <section
      className={clsx(
        HERO,
        "items-center justify-center gap-3 p-10 text-center",
      )}
    >
      <p className="text-[15px] font-medium">Nothing at risk right now</p>
      <p className="max-w-md text-[13px] text-muted">
        Every active load is on plan. When one may miss its window, it shows up
        here with its route, driver and truck.
      </p>
      <ButtonLink href="/shipments" size="sm">
        All shipments
      </ButtonLink>
    </section>
  );
}

/* ---------- Operations brief ---------- */

const KIND_ICON: Record<
  string,
  React.ComponentType<{ size?: number; className?: string }>
> = {
  assign_driver: UserPlus,
  email_customer: Mail,
  vehicle_in_shop: Wrench,
  driver_document: FileText,
  briefing: Newspaper,
  daily_report: BarChart3,
  resequence_route: Waypoints,
  rebook_delivery: CalendarClock,
  escalate_exception: Siren,
};

export function OperationsBrief({
  b,
  tz,
  canRun,
}: {
  b: HomeBrief;
  tz: string;
  canRun: boolean;
}) {
  const proposed = b.suggestions;
  // Bars are scaled to the biggest cause, like a ranked list; the exact share is in the tooltip.
  const top = Math.max(0.01, ...b.causes.map((c) => c.share));
  const sub = b.last_run_at
    ? `${b.engine === "llm" ? "LLM" : b.engine ? "Rules" : "Agents"} · last run ${fmtDateWith(b.last_run_at, tz, { hour: "numeric", minute: "2-digit" })}`
    : "Agents haven't run yet";
  return (
    <section className="flex flex-col gap-3 rounded-3xl border border-brand-100 bg-brand-50 p-5 xl:w-[464px] xl:shrink-0">
      <header className="flex items-center gap-3">
        <AgentOrb size={28} />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="text-[15px] font-medium">Operations brief</p>
          <p
            className="truncate text-[11px] font-medium tracking-[0.055em] text-brand uppercase"
            title={b.last_run_at ? timeAgo(b.last_run_at, tz) : undefined}
          >
            {sub}
          </p>
        </div>
        {canRun && <RunAgentsIcon />}
      </header>

      <p className="text-[22px] leading-7 font-light tracking-[-0.02em]">
        {b.headline}
      </p>

      <div>
        <Eyebrow>Why · contributing causes</Eyebrow>
        {b.causes.length === 0 ? (
          <p className="mt-2 text-[13px] text-muted">
            Nothing is holding loads back right now.
          </p>
        ) : (
          <ul className="mt-2.5 space-y-2">
            {b.causes.map((c) => (
              <li
                key={`${c.kind}:${c.label}`}
                className="flex items-center gap-3 text-[13px]"
                title={`${c.loads} load${c.loads === 1 ? "" : "s"} · ${Math.round(c.share * 100)}% of affected`}
              >
                <span className="num w-[18px] shrink-0 text-[12px] font-medium text-brand">
                  {String(c.loads).padStart(2, "0")}
                </span>
                <span className="min-w-0 flex-1 truncate">{c.label}</span>
                <span className="h-1 w-16 shrink-0 rounded-full bg-brand-100">
                  <span
                    className="block h-full rounded-full bg-brand"
                    style={{
                      width: `${Math.max(6, Math.round((c.share / top) * 100))}%`,
                    }}
                  />
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <Eyebrow>Proposed · needs your approval</Eyebrow>
        {proposed.length === 0 ? (
          <p className="mt-2 text-[13px] text-muted">
            No open recommendations from the agents.
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {proposed.map((g) => {
              const k = suggestionKind(g.kind);
              const Icon = KIND_ICON[g.kind] ?? Sparkles;
              return (
                <li key={`${g.agent}:${g.kind}`}>
                  <Link
                    href={k.href}
                    className="flex h-[34px] items-center gap-2 rounded-full bg-white px-3 text-[13px] hover:shadow-card"
                  >
                    <Icon size={15} className="shrink-0 text-brand" />
                    <span className="truncate font-medium">
                      {k.label(g.count)}
                    </span>
                    <span className="truncate text-[12px] text-muted">
                      {g.agent_label}
                      {g.needs_approval ? "" : " · for information"}
                    </span>
                    <ChevronRight
                      size={15}
                      className="ml-auto shrink-0 text-muted"
                    />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
        <Link
          href="/agents?drawer=approvals"
          className="inline-flex h-8 items-center gap-1.5 rounded-full bg-brand px-3 text-[12px] font-medium text-white hover:bg-brand-600"
        >
          <Check size={14} /> Review recommendations
        </Link>
        <Link
          href="/agents/activity"
          className="inline-flex h-8 items-center rounded-full px-3 text-[12px] font-medium text-ink-2 hover:bg-white"
        >
          View AI activity
        </Link>
      </div>
    </section>
  );
}

/* ---------- Bottom row ---------- */

export type TodayItem = {
  label: string;
  count: number;
  note: string;
  href: string;
  tone?: "bad" | "warn";
};

export function NeedsYouToday({
  items,
  className,
}: {
  items: TodayItem[];
  className?: string;
}) {
  const shown = items.filter((i) => i.count > 0);
  return (
    <Panel className={clsx("p-5", className)}>
      <p className="text-[15px] font-medium">Needs you today</p>
      {shown.length === 0 ? (
        <p className="mt-4 rounded-xl bg-white px-4 py-6 text-center text-[13px] text-muted">
          You&apos;re all caught up.
        </p>
      ) : (
        <ul className="mt-4 space-y-2">
          {shown.map((i) => (
            <li key={i.label}>
              <Link
                href={i.href}
                className="flex items-center gap-3 rounded-xl bg-white px-4 py-2.5 text-[13px] hover:shadow-card"
              >
                <span
                  className={clsx(
                    "num w-8 text-[17px]",
                    i.tone === "bad"
                      ? "text-bad"
                      : i.tone === "warn"
                        ? "text-warn"
                        : "",
                  )}
                >
                  {i.count}
                </span>
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate font-medium">{i.label}</span>
                  <span className="block truncate text-[12px] text-muted">
                    {i.note}
                  </span>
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
  const rates = series
    .map((p) => p.rate)
    .filter((r): r is number => r !== null && r !== undefined);
  if (rates.length === 0) {
    return (
      <p className="mt-2 text-[12px] text-muted">
        No deliveries in the last 7 days.
      </p>
    );
  }
  const lo = Math.min(0.8, Math.floor(Math.min(...rates) * 10) / 10);
  const x = (i: number) =>
    pad + (i / Math.max(1, series.length - 1)) * (W - pad * 2);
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
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-16 w-full"
        role="img"
        aria-label="On-time rate for each of the last 7 days"
      >
        <line
          x1={pad}
          x2={W - pad}
          y1={y(1)}
          y2={y(1)}
          stroke="var(--color-line-strong)"
          strokeDasharray="3 3"
        />
        {segments.map((d) => (
          <path
            key={d}
            d={d}
            fill="none"
            stroke="var(--color-brand)"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}
        {series.map((p, i) =>
          p.rate === null || p.rate === undefined ? null : (
            <circle
              key={p.day}
              cx={x(i)}
              cy={y(p.rate)}
              r={i === series.length - 1 ? 3.5 : 2.5}
              fill={p.rate < 0.9 ? "var(--color-bad)" : "var(--color-brand)"}
            >
              <title>{`${fmtDateWith(`${p.day}T12:00:00Z`, "UTC", { weekday: "short", month: "short", day: "numeric" })}: ${Math.round(p.rate * 100)}% of ${p.delivered}`}</title>
            </circle>
          ),
        )}
      </svg>
      <div className="flex justify-between text-[11px] text-faint">
        <span>
          {fmtDateWith(`${series[0]!.day}T12:00:00Z`, "UTC", {
            weekday: "short",
          })}
        </span>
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
  const week = series.reduce(
    (a, p) => [a[0]! + p.delivered, a[1]! + p.on_time],
    [0, 0],
  );
  return (
    <Panel className={clsx("p-5", className)}>
      <div className="flex items-baseline justify-between">
        <p className="text-[15px] font-medium">Today&apos;s deliveries</p>
        <Link href="/analytics" className="text-[12px] font-medium text-brand">
          Analytics →
        </Link>
      </div>
      {due === 0 ? (
        <p className="mt-4 rounded-xl bg-white px-4 py-4 text-center text-[13px] text-muted">
          No deliveries are due today.
        </p>
      ) : (
        <div className="mt-4 grid grid-cols-3 gap-2">
          {[
            { k: "Due", v: fmtInt(due) },
            { k: "Delivered", v: fmtInt(delivered) },
            {
              k: "On time",
              v:
                rate === null || rate === undefined
                  ? "—"
                  : `${Math.round(rate * 100)}%`,
              sub: delivered ? `${onTime} of ${delivered}` : "none yet",
            },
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

export function ExpiringSoon({
  items,
  className,
}: {
  items: HomeComplianceItem[];
  className?: string;
}) {
  const shown = items.slice(0, 6);
  return (
    <Panel className={clsx("p-5", className)}>
      <div className="flex items-baseline justify-between">
        <p className="text-[15px] font-medium">Expiring soon</p>
        <span className="text-[12px] text-muted">Next 30 days</span>
      </div>
      {shown.length === 0 ? (
        <p className="mt-4 rounded-xl bg-white px-4 py-6 text-center text-[13px] text-muted">
          No licences, medical cards, registrations, insurance or inspections
          due.
        </p>
      ) : (
        <ul className="mt-4 space-y-2">
          {shown.map((c) => {
            const t = DOC_TONE(c.days_left);
            return (
              <li key={`${c.entity_id}:${c.document}`}>
                <Link
                  href={c.href}
                  className="flex items-center gap-3 rounded-xl bg-white px-4 py-2.5 text-[13px] hover:shadow-card"
                >
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block truncate font-medium">{c.name}</span>
                    <span className="block truncate text-[12px] text-muted">
                      {c.document} · {c.days_left < 0 ? "was due" : "due"}{" "}
                      {fmtDateWith(`${c.due_on}T12:00:00Z`, "UTC", {
                        month: "short",
                        day: "numeric",
                      })}
                    </span>
                  </span>
                  <Pill tone={t.tone}>{t.text}</Pill>
                </Link>
              </li>
            );
          })}
          {items.length > shown.length && (
            <li>
              <Link
                href="/exceptions"
                className="block px-1 pt-1 text-[12px] font-medium text-brand"
              >
                {items.length - shown.length} more →
              </Link>
            </li>
          )}
        </ul>
      )}
    </Panel>
  );
}

export function RecentActivity({
  items,
  tz,
  className,
}: {
  items: AuditItem[] | null;
  tz: string;
  className?: string;
}) {
  return (
    <Panel className={clsx("p-5", className)}>
      <div className="flex items-baseline justify-between">
        <p className="text-[15px] font-medium">Recent activity</p>
        <Link
          href="/settings/audit"
          className="text-[12px] font-medium text-brand"
        >
          Audit log →
        </Link>
      </div>
      {items === null ? (
        <p className="mt-4 rounded-xl bg-white px-4 py-6 text-center text-[13px] text-muted">
          Activity couldn&apos;t load.
        </p>
      ) : items.length === 0 ? (
        <p className="mt-4 rounded-xl bg-white px-4 py-6 text-center text-[13px] text-muted">
          No activity in the last 30 days.
        </p>
      ) : (
        <ol className="mt-4 space-y-3">
          {items.map((i) => (
            <li key={i.id} className="flex gap-3 text-[12.5px]">
              <span
                className={clsx(
                  "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                  i.actor_kind === "agent"
                    ? "bg-brand"
                    : i.actor_kind === "person"
                      ? "bg-ink"
                      : "bg-faint",
                )}
              />
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block truncate">
                  <span className="font-medium">{i.actor_name}</span>{" "}
                  <span className="text-ink-2">· {i.action}</span>
                </span>
                <span
                  className="block truncate text-[12px] text-muted"
                  title={i.target}
                >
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
