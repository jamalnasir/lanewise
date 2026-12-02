import clsx from "clsx";

import { fmtInt } from "@/lib/format";

/** The trailer's pallet positions, nose to tail: filled for the pallets on this load, empty for
 *  the rest of the vehicle's capacity. We don't track where each pallet sits, so the layout is
 *  shown as filled from the nose; weights are the load's average per pallet. */
export function LoadPlan({
  pallets,
  weightLb,
  capacity,
  equipment,
  vehicle,
  commodity,
}: {
  pallets: number;
  weightLb: number;
  capacity: number | null;
  equipment: string;
  vehicle: string;
  commodity: string;
}) {
  const slots = capacity && capacity >= pallets ? capacity : Math.max(pallets, 0);
  const perRow = slots > 14 ? Math.ceil(slots / 2) : slots;
  const avg = pallets ? Math.round(weightLb / pallets) : 0;
  const share = capacity ? Math.round((pallets / capacity) * 100) : null;

  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-3xl bg-panel p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-[15px] font-medium">Load plan{[equipment, vehicle].filter(Boolean).length ? ` · ${[equipment, vehicle].filter(Boolean).join(" ")}` : ""}</h2>
          <p className="text-[12px] text-muted">
            {capacity ? `${pallets} of ${capacity} positions` : `${pallets} pallets`} · {fmtInt(weightLb)} lb · nose to tail
          </p>
        </div>
        {share !== null && <span className="num shrink-0 rounded-full bg-white px-2.5 py-1 text-[12px] font-medium">{share}% full</span>}
      </div>

      {slots > 0 ? (
        <div className="@container">
          <div className="grid w-full gap-1" style={{ gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))` }} aria-label={`${pallets} loaded positions of ${slots}`}>
            {Array.from({ length: slots }, (_, i) => {
              const loaded = i < pallets;
              return (
                <span
                  key={i}
                  title={loaded ? `Position ${i + 1} · about ${fmtInt(avg)} lb` : `Position ${i + 1} · empty`}
                  className={clsx(
                    "num flex aspect-square max-h-[40px] w-full flex-col items-center justify-center rounded-md text-[10px] leading-tight",
                    loaded ? "bg-ink font-medium text-white" : "border border-line-strong bg-white text-faint",
                  )}
                >
                  {String(i + 1).padStart(2, "0")}
                  {loaded && avg > 0 && <span className="hidden text-[9px] text-white/70 @[380px]:block">{avg >= 1000 ? `${(avg / 1000).toFixed(1)}k` : avg}</span>}
                </span>
              );
            })}
          </div>
        </div>
      ) : (
        <p className="text-[13px] text-muted">No pallets recorded for this load.</p>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-2">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-ink" /> Loaded
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm border border-line-strong bg-white" /> Empty
        </span>
        {commodity && <span className="text-muted">· {commodity}</span>}
        <span className="ml-auto text-muted">{capacity ? "Layout estimated; weights are the average per pallet" : "Vehicle capacity not set"}</span>
      </div>
    </section>
  );
}
