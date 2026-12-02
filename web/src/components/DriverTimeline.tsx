import clsx from "clsx";
import Link from "next/link";

import { Avatar } from "@/components/ui";
import type { DispatchTimeline, TimelineBlock } from "@/lib/api";
import { DRIVER_STATUS } from "@/lib/fleet";

const TONE: Record<TimelineBlock["tone"], string> = {
  done: "bg-panel-2 text-muted",
  active: "bg-brand text-white",
  late: "bg-bad text-white",
  planned: "border border-line-strong bg-white text-ink",
  problem: "border border-bad/50 bg-bad-bg text-bad",
};

const LANE = 30; // px per stacked lane (a 26px bar + gap)
const MAX_LANES = 3;
const COL = 168; // driver column width, px

const RANK: Record<TimelineBlock["tone"], number> = { late: 0, problem: 1, active: 2, planned: 3, done: 4 };

/** Home view: what still matters today, i.e. every load not yet delivered plus the latest delivered one. */
function relevant(blocks: TimelineBlock[]) {
  const open = blocks.filter((b) => b.tone !== "done");
  const lastDone = blocks.filter((b) => b.tone === "done").sort((a, b) => b.end - a.end)[0];
  return lastDone ? [lastDone, ...open] : open;
}

/** Puts overlapping bars on separate lanes (first lane that's free), so none hides another. */
function lanes<T extends { start: number; end: number }>(items: T[]): { item: T; lane: number }[] {
  const ends: number[] = [];
  return [...items]
    .sort((a, b) => a.start - b.start)
    .map((item) => {
      let lane = ends.findIndex((end) => end <= item.start);
      if (lane === -1) lane = ends.length;
      ends[lane] = item.end;
      return { item, lane };
    });
}

/** Like lanes(), but the most urgent item claims a lane first (late, then problem, on the road, to come, delivered). */
function lanesByUrgency<T extends { start: number; end: number; rank: number }>(items: T[]): { item: T; lane: number }[] {
  const taken: { start: number; end: number }[][] = [];
  return [...items]
    .sort((a, b) => a.rank - b.rank || a.start - b.start)
    .map((item) => {
      let lane = taken.findIndex((l) => l.every((o) => o.end <= item.start || o.start >= item.end));
      if (lane === -1) lane = taken.push([]) - 1;
      taken[lane]!.push(item);
      return { item, lane };
    });
}

const clock = (h: number) => {
  const hh = Math.floor(h);
  return `${String(hh).padStart(2, "0")}:${String(Math.round((h - hh) * 60)).padStart(2, "0")}`;
};

/**
 * Each driver's loads for the day, from real shipments: a bar runs from the pickup window
 * opening to the delivery (ETA, or the delivery window's end). Grey is delivered, purple is on
 * the road, red is running late, outlined is still to come. Dashed bars are open "assign driver"
 * suggestions from the dispatch agent.
 */
export function DriverTimeline({
  data,
  maxRows,
  showUnassigned = true,
  focus = "all",
  legend = true,
  headerClassName,
  window,
}: {
  data: DispatchTimeline;
  maxRows?: number;
  showUnassigned?: boolean;
  /** "today": per driver, only loads not yet delivered plus the latest delivered one; drivers with loads in progress first. */
  focus?: "all" | "today";
  legend?: boolean;
  /** Extra classes for the hour header, e.g. to make it sticky inside a scrolling box. */
  headerClassName?: string;
  /** [start, end] hours to show instead of the data's full range (bars outside are clipped). */
  window?: [number, number];
}) {
  const [START, END] = window ?? [data.start_hour, data.end_hour];
  const span = END - START;
  const left = (h: number) => `${((Math.min(Math.max(h, START), END) - START) / span) * 100}%`;
  const width = (a: number, b: number) => `${((Math.min(Math.max(b, START), END) - Math.min(Math.max(a, START), END)) / span) * 100}%`;
  const visible = (b: { start: number; end: number }) => b.end > START && b.start < END;
  const step = span > 14 ? 3 : 2;
  const ticks = Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => START + i * step);
  const now = data.now_hour !== null && data.now_hour !== undefined && data.now_hour >= START && data.now_hour <= END ? data.now_hour : null;
  const all =
    focus === "today"
      ? data.rows
          .map((r) => ({ ...r, blocks: relevant(r.blocks) }))
          .map((r, i) => ({ r, i, rank: Math.min(5, ...r.blocks.filter(visible).map((b) => RANK[b.tone])) }))
          .sort((a, b) => a.rank - b.rank || a.i - b.i)
          .map((x) => x.r)
      : data.rows;
  const rows = maxRows ? all.slice(0, maxRows) : all;
  const maxLanes = focus === "today" ? 1 : MAX_LANES;
  const place = focus === "today" ? lanesByUrgency : lanes;
  const unassigned = showUnassigned ? data.unassigned.filter(visible) : [];

  const bar = (b: TimelineBlock, lane = 0) => (
    <Link
      key={b.shipment_id}
      href={`/shipments/${b.shipment_id}`}
      title={`${b.number} · ${b.customer} · ${b.lane} · ${b.status.replaceAll("_", " ")}${b.delay_minutes > 0 ? ` · +${b.delay_minutes} min` : ""}\n${clock(b.start)}–${clock(b.end)}`}
      className={clsx("num absolute flex h-[26px] min-w-[6px] items-center overflow-hidden rounded-[10px] px-2 text-[12px] font-medium whitespace-nowrap hover:z-10 hover:ring-2 hover:ring-brand-200", TONE[b.tone])}
      style={{ left: left(b.start), width: width(b.start, b.end), top: lane * LANE }}
    >
      {b.number.replace(/^[A-Z]+-/, "")}
    </Link>
  );

  if (rows.length === 0 && unassigned.length === 0) {
    return <p className="rounded-2xl bg-white p-8 text-center text-[13px] text-muted">No drivers on the roster yet.</p>;
  }

  return (
    <div>
      <div className={clsx("grid items-end pb-1.5", headerClassName)} style={{ gridTemplateColumns: `${COL}px 1fr` }}>
        <span className="eyebrow pl-2">Driver</span>
        <div className="relative h-6">
          {ticks.map((h, i) => (
            <span
              key={h}
              className={clsx(
                "num absolute top-1 text-[12px] font-medium text-muted",
                i === 0 ? "" : i === ticks.length - 1 ? "-translate-x-full" : "-translate-x-1/2",
                // Hide an hour label the "now" badge would sit on top of.
                now !== null && Math.abs(h - now) < span * 0.06 && "invisible",
              )}
              style={{ left: left(h) }}
            >
              {clock(h)}
            </span>
          ))}
          {now !== null && (
            <span className="num absolute top-0 z-20 -translate-x-1/2 rounded-full bg-brand px-2 py-0.5 text-[12px] font-medium text-white" style={{ left: left(now) }}>
              {clock(now)}
            </span>
          )}
        </div>
      </div>
      <div className="relative">
        {ticks.filter((h) => h < END).map((h) => (
          <span key={h} aria-hidden className="pointer-events-none absolute top-0 bottom-0 w-px bg-line" style={{ left: `calc(${COL}px + (100% - ${COL}px) * ${(h - START) / span})` }} />
        ))}
        {now !== null && <span className="pointer-events-none absolute top-0 bottom-0 z-10 w-[2px] bg-brand" style={{ left: `calc(${COL}px + (100% - ${COL}px) * ${(now - START) / span})` }} />}
        {unassigned.length > 0 && (
          <div className="grid min-h-12 items-center border-t border-line py-[11px]" style={{ gridTemplateColumns: `${COL}px 1fr` }}>
            <div className="pl-2 leading-tight">
              <p className="text-[12px] font-medium">Unassigned</p>
              <p className="text-[12px] text-warn">
                {data.unassigned.length} load{data.unassigned.length === 1 ? "" : "s"} need a driver
              </p>
            </div>
            {(() => {
              const placed = place(unassigned.map((b) => ({ ...b, rank: RANK[b.tone] }))).filter((p) => p.lane < maxLanes);
              const n = Math.max(1, ...placed.map((p) => p.lane + 1));
              return (
                <div className="relative" style={{ height: n * LANE - 4 }}>
                  {placed.map(({ item, lane }) => bar({ ...item, tone: item.tone === "late" ? "late" : "planned" }, lane))}
                </div>
              );
            })()}
          </div>
        )}
        {rows.map((row) => {
          const st = DRIVER_STATUS[row.status];
          const blocks = row.blocks.filter(visible);
          const placed = place([...blocks.map((b) => ({ ...b, kind: "load" as const, rank: RANK[b.tone] })), ...row.suggestions.filter(visible).map((s) => ({ ...s, kind: "suggestion" as const, rank: 3 }))]);
          const shown = placed.filter((p) => p.lane < maxLanes);
          const hidden = placed.length - shown.length;
          const n = Math.max(1, ...shown.map((p) => p.lane + 1));
          // The late badge sits after the last late bar that's actually drawn.
          const last = shown
            .flatMap((p) => (p.item.kind === "load" ? [p.item] : []))
            .filter((b) => b.tone === "late" && b.delay_minutes > 0)
            .sort((a, b) => a.end - b.end)
            .at(-1);
          return (
            <div key={row.driver_id} className="grid min-h-12 items-center border-t border-line py-[11px]" style={{ gridTemplateColumns: `${COL}px 1fr` }}>
              <Link href={`/drivers/${row.driver_id}`} className="group flex min-w-0 items-center gap-3 pr-3 pl-2">
                <Avatar name={row.name} size={28} />
                <span className="min-w-0 leading-4">
                  <span className="block truncate text-[12px] font-medium group-hover:text-brand">{row.name}</span>
                  <span className={clsx("block truncate text-[12px]", row.status === "available" ? "text-ok" : row.late_minutes > 0 ? "text-bad" : "text-muted")}>
                    {st?.label ?? row.status}
                    {row.vehicle ? ` · ${row.vehicle}` : ""}
                  </span>
                </span>
              </Link>
              <div className="relative" style={{ height: n * LANE - 4 }}>
                {shown.map(({ item, lane }) =>
                  item.kind === "load" ? (
                    bar(item, lane)
                  ) : (
                    <Link
                      key={item.suggestion_id}
                      href="/agents"
                      title={item.title}
                      className="absolute flex h-[26px] items-center gap-1.5 overflow-hidden rounded-[10px] border-[1.5px] border-dashed border-brand-200 bg-brand-50 px-2 text-[12px] font-medium whitespace-nowrap text-brand"
                      style={{ left: left(item.start), width: width(item.start, item.end), top: lane * LANE }}
                    >
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand" />
                      {item.number.replace(/^[A-Z]+-/, "")}
                    </Link>
                  ),
                )}
                {last && visible(last) && last.end < END - 0.8 && (
                  <span className="num pointer-events-none absolute top-0 flex h-[26px] items-center rounded-[10px] border border-bad/40 bg-bad-bg px-2 text-[12px] font-medium text-bad" style={{ left: `calc(${left(last.end)} + 6px)` }}>
                    +{last.delay_minutes}m
                  </span>
                )}
                {hidden > 0 && (
                  <Link href={`/drivers/${row.driver_id}`} className="absolute right-0 bottom-0 rounded-full bg-panel px-2 py-0.5 text-[11.5px] text-muted hover:text-ink">
                    +{hidden} more
                  </Link>
                )}
                {placed.length === 0 && <span className="absolute inset-y-0 left-0 flex items-center text-[12px] text-faint">No loads today</span>}
              </div>
            </div>
          );
        })}
      </div>
      {legend && <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[12px] text-muted">
        {[
          ["bg-panel-2", "Delivered"],
          ["bg-brand", "On the road"],
          ["bg-bad", "Running late"],
          ["border border-line-strong bg-white", "Still to come"],
          ["border-[1.5px] border-dashed border-brand-200 bg-brand-50", "AI suggestion"],
        ].map(([cls, label]) => (
          <span key={label} className="flex items-center gap-1.5">
            <span className={clsx("h-3 w-5 rounded", cls)} /> {label}
          </span>
        ))}
        {maxRows && data.rows.length > maxRows && <span className="ml-auto">Showing {maxRows} of {data.rows.length} drivers</span>}
      </div>}
    </div>
  );
}
