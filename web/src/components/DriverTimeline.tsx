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

const LANE = 40; // px per stacked lane (a 36px bar + gap)
const MAX_LANES = 3;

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
export function DriverTimeline({ data, maxRows, showUnassigned = true }: { data: DispatchTimeline; maxRows?: number; showUnassigned?: boolean }) {
  const { start_hour: START, end_hour: END } = data;
  const span = END - START;
  const left = (h: number) => `${((Math.min(Math.max(h, START), END) - START) / span) * 100}%`;
  const width = (a: number, b: number) => `${((Math.min(Math.max(b, START), END) - Math.min(Math.max(a, START), END)) / span) * 100}%`;
  const visible = (b: { start: number; end: number }) => b.end > START && b.start < END;
  const step = span > 14 ? 3 : 2;
  const ticks = Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => START + i * step);
  const now = data.now_hour !== null && data.now_hour !== undefined && data.now_hour >= START && data.now_hour <= END ? data.now_hour : null;
  const rows = maxRows ? data.rows.slice(0, maxRows) : data.rows;
  const unassigned = showUnassigned ? data.unassigned.filter(visible) : [];

  const bar = (b: TimelineBlock, lane = 0) => (
    <Link
      key={b.shipment_id}
      href={`/shipments/${b.shipment_id}`}
      title={`${b.number} · ${b.customer} · ${b.lane} · ${b.status.replaceAll("_", " ")}${b.delay_minutes > 0 ? ` · +${b.delay_minutes} min` : ""}\n${clock(b.start)}–${clock(b.end)}`}
      className={clsx("num absolute flex h-9 min-w-[6px] items-center overflow-hidden rounded-[10px] px-2.5 text-[13px] font-medium whitespace-nowrap hover:z-10 hover:ring-2 hover:ring-brand-200", TONE[b.tone])}
      style={{ left: left(b.start), width: width(b.start, b.end), top: lane * LANE }}
    >
      {b.number.replace(/^[A-Z]+-/, "")}
    </Link>
  );

  if (rows.length === 0 && unassigned.length === 0) {
    return <p className="rounded-2xl bg-white p-8 text-center text-[14px] text-muted">No drivers on the roster yet.</p>;
  }

  return (
    <div>
      <div className="grid grid-cols-[190px_1fr] items-end pb-2">
        <span className="eyebrow">Driver</span>
        <div className="relative h-8">
          {ticks.map((h, i) => (
            <span
              key={h}
              className={clsx("num absolute text-[13px] text-muted", i === 0 ? "" : i === ticks.length - 1 ? "-translate-x-full" : "-translate-x-1/2")}
              style={{ left: left(h) }}
            >
              {clock(h)}
            </span>
          ))}
          {now !== null && (
            <span className="num absolute -top-1 z-20 -translate-x-1/2 rounded-full bg-brand px-2.5 py-1 text-[12.5px] font-semibold text-white" style={{ left: left(now) }}>
              {clock(now)}
            </span>
          )}
        </div>
      </div>
      <div className="relative">
        {now !== null && <span className="pointer-events-none absolute top-0 bottom-0 z-10 w-[2px] bg-brand" style={{ left: `calc(190px + (100% - 190px) * ${(now - START) / span})` }} />}
        {unassigned.length > 0 && (
          <div className="grid grid-cols-[190px_1fr] items-center border-t border-line py-2.5">
            <div className="leading-tight">
              <p className="text-[14.5px] font-medium">Unassigned</p>
              <p className="text-[13px] text-warn">
                {data.unassigned.length} load{data.unassigned.length === 1 ? "" : "s"} need a driver
              </p>
            </div>
            {(() => {
              const placed = lanes(unassigned).filter((p) => p.lane < MAX_LANES);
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
          const placed = lanes([...blocks.map((b) => ({ ...b, kind: "load" as const })), ...row.suggestions.filter(visible).map((s) => ({ ...s, kind: "suggestion" as const }))]);
          const shown = placed.filter((p) => p.lane < MAX_LANES);
          const hidden = placed.length - shown.length;
          const n = Math.max(1, ...shown.map((p) => p.lane + 1));
          const last = [...row.blocks].reverse().find((b) => b.tone === "late" && b.delay_minutes > 0);
          return (
            <div key={row.driver_id} className="grid grid-cols-[190px_1fr] items-center border-t border-line py-2.5">
              <Link href={`/drivers/${row.driver_id}`} className="group flex min-w-0 items-center gap-3 pr-3">
                <Avatar name={row.name} size={34} />
                <span className="min-w-0 leading-tight">
                  <span className="block truncate text-[14.5px] font-medium group-hover:text-brand">{row.name}</span>
                  <span className={clsx("block truncate text-[13px]", row.status === "available" ? "text-ok" : row.late_minutes > 0 ? "text-bad" : "text-muted")}>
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
                      className="absolute flex h-9 items-center gap-1.5 overflow-hidden rounded-[10px] border-[1.5px] border-dashed border-brand-200 bg-brand-50 px-2.5 text-[13px] font-medium whitespace-nowrap text-brand"
                      style={{ left: left(item.start), width: width(item.start, item.end), top: lane * LANE }}
                    >
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand" />
                      {item.number.replace(/^[A-Z]+-/, "")}
                    </Link>
                  ),
                )}
                {last && visible(last) && last.end < END - 0.8 && (
                  <span className="num pointer-events-none absolute top-1.5 rounded-full border border-bad/40 bg-bad-bg px-2 py-0.5 text-[12px] font-medium text-bad" style={{ left: `calc(${left(last.end)} + 6px)` }}>
                    +{last.delay_minutes}m
                  </span>
                )}
                {hidden > 0 && (
                  <Link href={`/drivers/${row.driver_id}`} className="absolute right-0 bottom-0 rounded-full bg-panel px-2 py-0.5 text-[12px] text-muted hover:text-ink">
                    +{hidden} more
                  </Link>
                )}
                {placed.length === 0 && <span className="absolute inset-y-0 left-0 flex items-center text-[13px] text-faint">No loads today</span>}
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[12.5px] text-muted">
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
      </div>
    </div>
  );
}
