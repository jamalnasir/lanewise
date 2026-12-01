import clsx from "clsx";

import { Avatar } from "@/components/ui";
import { driverTimeline } from "@/lib/demo";

const START = 6;
const END = 18;
const pct = (h: number) => `${((h - START) / (END - START)) * 100}%`;
const width = (a: number, b: number) => `${((b - a) / (END - START)) * 100}%`;

export function DriverTimeline({ now = 11.97 }: { now?: number }) {
  const hours = [6, 8, 10, 12, 14, 16, 18];
  return (
    <div>
      <div className="grid grid-cols-[180px_1fr] items-end pb-2">
        <span className="eyebrow">Driver</span>
        <div className="relative h-8">
          {hours.map((h) => (
            <span key={h} className="num absolute -translate-x-1/2 text-[13px] text-muted" style={{ left: pct(h) }}>
              {String(h).padStart(2, "0")}:00
            </span>
          ))}
          <span
            className="num absolute -top-1 -translate-x-1/2 rounded-full bg-brand px-2.5 py-1 text-[12.5px] font-semibold text-white"
            style={{ left: pct(now) }}
          >
            {Math.floor(now)}:{String(Math.round((now % 1) * 60)).padStart(2, "0")}
          </span>
        </div>
      </div>
      <div className="relative">
        <span className="absolute top-0 bottom-0 z-10 w-[2px] bg-brand" style={{ left: `calc(180px + (100% - 180px) * ${(now - START) / (END - START)})` }} />
        {driverTimeline.map((row) => (
          <div key={row.driver} className="grid grid-cols-[180px_1fr] items-center border-t border-line py-2.5">
            <div className="flex items-center gap-3">
              <Avatar name={row.driver} size={36} />
              <div className="leading-tight">
                <p className="text-[14.5px] font-medium">{row.driver}</p>
                <p className={clsx("text-[13px]", "available" in row && row.available ? "text-ok" : "text-muted")}>{row.sub}</p>
              </div>
            </div>
            <div className="relative h-9">
              {row.blocks.map((b) => (
                <span
                  key={b.label}
                  className={clsx(
                    "num absolute top-0 flex h-9 items-center rounded-[10px] px-3 text-[13.5px] font-medium",
                    b.tone === "brand" && "bg-brand text-white",
                    b.tone === "bad" && "bg-bad text-white",
                    b.tone === "muted" && "bg-panel-2 text-muted",
                  )}
                  style={{ left: pct(b.from), width: width(b.from, b.to) }}
                >
                  {b.label}
                </span>
              ))}
              {"late" in row && row.late && (
                <span
                  className="num absolute top-1 rounded-full border border-bad/40 bg-bad-bg px-2 py-0.5 text-[12.5px] font-medium text-bad"
                  style={{ left: `calc(${pct(row.blocks[row.blocks.length - 1]!.to)} + 6px)` }}
                >
                  {row.late}
                </span>
              )}
              {"next" in row && row.next && (
                <span
                  className="num absolute top-0 flex h-9 items-center rounded-[10px] border border-line-strong bg-white px-3 text-[13.5px]"
                  style={{ left: pct(row.next.from), width: width(row.next.from, row.next.to) }}
                >
                  {row.next.label}
                </span>
              )}
              {"suggestion" in row && row.suggestion && (
                <span
                  className="absolute top-0 flex h-9 items-center gap-1.5 rounded-[10px] border-[1.5px] border-dashed border-brand-200 bg-brand-50 px-3 text-[13.5px] font-medium text-brand"
                  style={{ left: pct(row.suggestion.from), width: width(row.suggestion.from, row.suggestion.to) }}
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-brand" />
                  {row.suggestion.label}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
