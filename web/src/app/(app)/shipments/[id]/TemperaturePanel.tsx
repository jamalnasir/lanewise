"use client";

import clsx from "clsx";
import { FileText, Plus, Thermometer, Unlink } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";

import { niceTicks, useWidth } from "@/components/analytics/useWidth";
import { toast } from "@/components/shell/Toaster";
import { Panel } from "@/components/ui";
import type { DeviceT, SensorRecordT } from "@/lib/api";
import { fmtDateWith } from "@/lib/format";

import { assignDeviceAction, setTemperatureRangeAction } from "../../settings/sensors/actions";
import { DeviceHealth } from "../../settings/sensors/DeviceHealth";

const H = 150;
const PAD = { l: 30, r: 6, t: 8, b: 20 };
const c1 = (v: string | number | null | undefined) => (v == null ? "—" : `${Number(v).toFixed(1)} °C`);
const field = "h-9 w-20 rounded-lg border border-line bg-white px-2 text-[13px] outline-none focus:border-brand focus:ring-4 focus:ring-brand-100";

function fmtMinutes(m: number) {
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

// One line per sensor: the first in ink (as with a single sensor), then distinct colours.
const LINE_COLORS = ["#111113", "#2f6fdb", "#d9731a", "#2f9a5a", "#8a4fc0"];

/** Temperature over time with the allowed range as a band, a line per sensor; readings outside it in red. */
function Chart({ rec, tz }: { rec: SensorRecordT; tz: string }) {
  const [ref, W] = useWidth<HTMLDivElement>(320);
  const [hover, setHover] = useState<number | null>(null);
  const pts = rec.points
    .filter((p) => p.temperature_c != null)
    .map((p) => ({ t: Date.parse(p.at), v: Number(p.temperature_c), at: p.at, device: p.device_id }));
  const sensors = [...new Set(pts.map((p) => p.device))];
  const label = (id: string) => rec.devices.find((d) => d.id === id)?.name ?? "Sensor (no longer on it)";
  const color = (id: string) => LINE_COLORS[sensors.indexOf(id) % LINE_COLORS.length]!;
  if (pts.length < 2) return null;
  const min = rec.min_c != null ? Number(rec.min_c) : null;
  const max = rec.max_c != null ? Number(rec.max_c) : null;
  const vals = pts.map((p) => p.v);
  const ticks = niceTicks(Math.min(...vals, min ?? Infinity) - 0.5, Math.max(...vals, max ?? -Infinity) + 0.5, 3);
  const lo = ticks[0]!;
  const hi = ticks[ticks.length - 1]!;
  const t0 = pts[0]!.t;
  const t1 = pts[pts.length - 1]!.t;
  const x = (t: number) => PAD.l + ((t - t0) / (t1 - t0 || 1)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo || 1)) * (H - PAD.t - PAD.b);
  const lines = sensors.map((id) => ({
    id,
    d: pts
      .filter((p) => p.device === id)
      .map((p, k) => `${k ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`)
      .join(" "),
  }));
  const out = (v: number) => (max != null && v > max) || (min != null && v < min);
  const hp = hover !== null ? pts[hover] : null;
  const when = (iso: string) => fmtDateWith(iso, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <figure className="m-0">
      <div ref={ref} className="relative w-full" style={{ height: H }} onMouseLeave={() => setHover(null)}>
        <svg
          width={W}
          height={H}
          className="absolute top-0 left-0 block"
          role="img"
          aria-label={`Temperature from ${when(pts[0]!.at)} to ${when(pts[pts.length - 1]!.at)}, ${pts.length} readings${
            sensors.length > 1 ? ` from ${sensors.length} sensors` : ""
          }`}
          onMouseMove={(e) => {
            const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
            let best = 0;
            pts.forEach((p, k) => {
              if (Math.abs(x(p.t) - px) < Math.abs(x(pts[best]!.t) - px)) best = k;
            });
            setHover(best);
          }}
        >
          {(min != null || max != null) && (
            <rect x={PAD.l} width={W - PAD.l - PAD.r} y={y(max ?? hi)} height={Math.max(0, y(min ?? lo) - y(max ?? hi))} className="fill-ok-bg" />
          )}
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke="#e9e9e6" strokeDasharray="3 3" />
              <text x={0} y={y(t) + 4} className="fill-muted text-[11px]">
                {t}°
              </text>
            </g>
          ))}
          {lines.map((l) => (
            <path key={l.id} d={l.d} fill="none" stroke={color(l.id)} strokeWidth={1.5} strokeLinejoin="round" />
          ))}
          {pts.map((p, k) => (out(p.v) ? <circle key={k} cx={x(p.t)} cy={y(p.v)} r={2.5} className="fill-bad" /> : null))}
          {hp && (
            <>
              <line x1={x(hp.t)} x2={x(hp.t)} y1={PAD.t} y2={H - PAD.b} stroke="#c9c9d0" />
              <circle cx={x(hp.t)} cy={y(hp.v)} r={3.5} className={out(hp.v) ? "fill-bad" : "fill-ink"} />
            </>
          )}
          <text x={PAD.l} y={H - 4} className="fill-muted text-[11px]">
            {when(pts[0]!.at)}
          </text>
          <text x={W - PAD.r} y={H - 4} textAnchor="end" className="fill-muted text-[11px]">
            {when(pts[pts.length - 1]!.at)}
          </text>
        </svg>
        {hp && (
          <div
            className="pointer-events-none absolute top-0 rounded-lg bg-ink px-2 py-1 text-[11.5px] whitespace-nowrap text-white"
            style={{ left: Math.min(Math.max(0, x(hp.t) - 60), W - 130) }}
          >
            <span className="num font-medium">{hp.v.toFixed(1)} °C</span> · {when(hp.at)}
            {sensors.length > 1 && <> · {label(hp.device)}</>}
          </div>
        )}
      </div>
      {sensors.length > 1 && (
        <figcaption className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11.5px] text-muted">
          {sensors.map((id) => (
            <span key={id} className="inline-flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-3.5 rounded" style={{ backgroundColor: color(id) }} />
              {label(id)}
            </span>
          ))}
        </figcaption>
      )}
    </figure>
  );
}

/**
 * The shipment's required temperature range and what its sensors recorded: a chart, the range
 * kept or not, any excursions, and the devices riding with it.
 */
export function TemperaturePanel({
  shipmentId,
  rec,
  idle,
  canAct,
  active,
  tz,
}: {
  shipmentId: string;
  rec: SensorRecordT;
  idle: DeviceT[];
  canAct: boolean;
  active: boolean;
  tz: string;
}) {
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState(false);
  const [lo, setLo] = useState(rec.min_c != null ? String(Number(rec.min_c)) : "");
  const [hi, setHi] = useState(rec.max_c != null ? String(Number(rec.max_c)) : "");
  const [pick, setPick] = useState("");
  const hasRange = rec.min_c != null || rec.max_c != null;
  const empty = !hasRange && rec.readings === 0 && rec.devices.length === 0;
  if (empty && !(canAct && active)) return null;
  const pct = rec.in_range_pct;
  const open = rec.excursions.some((e) => !e.ended_at);
  const name = (id: string) => rec.devices.find((d) => d.id === id)?.name ?? "A sensor";
  const when = (iso: string) => fmtDateWith(iso, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const rangeText =
    rec.min_c != null && rec.max_c != null
      ? `${Number(rec.min_c)} to ${Number(rec.max_c)} °C`
      : rec.max_c != null
        ? `At most ${Number(rec.max_c)} °C`
        : rec.min_c != null
          ? `At least ${Number(rec.min_c)} °C`
          : "No range set";

  return (
    <Panel className="space-y-3 p-5">
      <div className="flex items-center justify-between gap-2">
        <p className="eyebrow flex items-center gap-2">
          <Thermometer size={13} /> Temperature
        </p>
        {open ? (
          <span className="rounded-full bg-bad-bg px-2 py-0.5 text-[11.5px] font-medium text-bad">Out of range now</span>
        ) : rec.excursions.length ? (
          <span className="rounded-full bg-warn-bg px-2 py-0.5 text-[11.5px] font-medium text-warn">Was out of range</span>
        ) : hasRange && rec.readings > 0 ? (
          <span className="rounded-full bg-ok-bg px-2 py-0.5 text-[11.5px] font-medium text-ok">Kept in range</span>
        ) : null}
      </div>

      {editing ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await setTemperatureRangeAction(shipmentId, lo.trim() || null, hi.trim() || null);
              if (!r.ok) return toast("Couldn't save the range", r.error);
              setEditing(false);
              const n = r.data.excursions.length;
              const noRange = r.data.min_c == null && r.data.max_c == null;
              toast(
                noRange ? "Temperature range removed" : "Temperature range saved",
                r.data.readings === 0 || noRange
                  ? undefined
                  : n
                    ? `Re-checked ${r.data.readings} readings: ${n} excursion${n === 1 ? "" : "s"}, ${fmtMinutes(r.data.minutes_out_of_range)} out of range`
                    : `Re-checked ${r.data.readings} readings: all within the range`,
              );
            });
          }}
        >
          <label>
            <span className="mb-1 block text-[12px] text-muted">Lowest °C</span>
            <input inputMode="decimal" value={lo} onChange={(e) => setLo(e.target.value)} placeholder="2" className={field} />
          </label>
          <label>
            <span className="mb-1 block text-[12px] text-muted">Highest °C</span>
            <input inputMode="decimal" value={hi} onChange={(e) => setHi(e.target.value)} placeholder="8" className={field} />
          </label>
          <button type="submit" disabled={pending} className="h-9 rounded-full bg-ink px-3 text-[12px] font-medium text-white">
            Save
          </button>
          <button type="button" onClick={() => setEditing(false)} className="h-9 px-2 text-[12px] text-muted hover:text-ink">
            Cancel
          </button>
        </form>
      ) : (
        <p className="flex items-center justify-between text-[13px]">
          <span className={clsx(!hasRange && "text-muted")}>{rangeText}</span>
          {canAct && active && (
            <button type="button" onClick={() => setEditing(true)} className="text-[12px] font-medium text-brand hover:underline">
              {hasRange ? "Change" : "Set a range"}
            </button>
          )}
        </p>
      )}

      {rec.readings > 0 && (
        <>
          <Chart rec={rec} tz={tz} />
          <dl className="grid grid-cols-3 gap-2 text-[12px]">
            <div>
              <dt className="text-muted">Lowest</dt>
              <dd className="num font-medium">{c1(rec.lowest_c)}</dd>
            </div>
            <div>
              <dt className="text-muted">Average</dt>
              <dd className="num font-medium">{c1(rec.average_c)}</dd>
            </div>
            <div>
              <dt className="text-muted">Highest</dt>
              <dd className="num font-medium">{c1(rec.highest_c)}</dd>
            </div>
          </dl>
          <p className="text-[12px] text-muted">
            {rec.readings} reading{rec.readings === 1 ? "" : "s"}
            {pct != null && ` · ${Math.round(pct * 1000) / 10}% in range`}
            {rec.minutes_out_of_range > 0 && ` · ${fmtMinutes(rec.minutes_out_of_range)} out of range`}
          </p>
        </>
      )}

      {rec.excursions.length > 0 && (
        <ul className="space-y-1.5">
          {rec.excursions.map((e) => (
            <li key={e.id} className={clsx("rounded-xl px-3 py-2 text-[12.5px]", e.ended_at ? "bg-warn-bg" : "bg-bad-bg text-bad")}>
              <span className="font-medium">
                {e.direction === "high" ? "Too warm" : "Too cold"}: {c1(e.worst_c)}
              </span>{" "}
              (limit {c1(e.limit_c)})
              <span className="block text-[11.5px] text-muted">
                {name(e.device_id)} · {when(e.started_at)}
                {e.ended_at ? ` to ${when(e.ended_at)}` : ", still out of range"}
              </span>
            </li>
          ))}
        </ul>
      )}

      {rec.readings > 0 && (
        <a
          href={`/api/shipments/${shipmentId}/temperature-log`}
          target="_blank"
          rel="noopener"
          className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-brand hover:underline"
        >
          <FileText size={14} /> Temperature log (PDF)
        </a>
      )}

      {(rec.devices.length > 0 || (canAct && active)) && (
        <div className="border-t border-line pt-3">
          <p className="mb-1.5 text-[12px] text-muted">Sensors on this shipment</p>
          {rec.devices.length === 0 && <p className="text-[12.5px] text-muted">None yet.</p>}
          <ul className="space-y-1">
            {rec.devices.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-2 text-[12.5px]">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate">{d.name}</span>
                  {d.last_temperature_c != null && <span className="num text-muted">{c1(d.last_temperature_c)}</span>}
                  <DeviceHealth device={d} />
                </span>
                {canAct && (
                  <button
                    type="button"
                    title="Take off this shipment"
                    aria-label={`Take ${d.name} off this shipment`}
                    disabled={pending}
                    className="rounded-full p-1 text-muted hover:bg-panel hover:text-ink"
                    onClick={() =>
                      start(async () => {
                        const r = await assignDeviceAction(d.id, null);
                        if (!r.ok) toast("Couldn't take it off", r.error);
                      })
                    }
                  >
                    <Unlink size={14} />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {canAct &&
            active &&
            (idle.length > 0 ? (
              <div className="mt-2 flex gap-2">
                <select
                  aria-label="Sensor to add"
                  value={pick}
                  onChange={(e) => setPick(e.target.value)}
                  className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-white px-2 text-[12.5px]"
                >
                  <option value="">Add a sensor…</option>
                  {idle.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!pick || pending}
                  className="flex h-9 items-center gap-1 rounded-full border border-line-strong bg-white px-3 text-[12px] font-medium hover:bg-panel disabled:opacity-50"
                  onClick={() =>
                    start(async () => {
                      const r = await assignDeviceAction(pick, shipmentId);
                      if (!r.ok) return toast("Couldn't add the sensor", r.error);
                      setPick("");
                    })
                  }
                >
                  <Plus size={14} /> Add
                </button>
              </div>
            ) : (
              <p className="mt-2 text-[12px] text-muted">
                No free sensors.{" "}
                <Link href="/settings/sensors" className="text-brand hover:underline">
                  Manage sensors
                </Link>
              </p>
            ))}
        </div>
      )}
    </Panel>
  );
}
