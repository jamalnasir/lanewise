import clsx from "clsx";

import { LEVEL_LABELS, LEVELS, levelRank, type Level } from "@/lib/agents";

/** Five segments, filled up to the level: Observe … Autonomous.
 * `wide`: an "Autonomy · <level>" line over a full-width bar (the agent cards). */
export function AutonomyMeter({ level, showLabel = true, wide = false, className }: { level: string; showLabel?: boolean; wide?: boolean; className?: string }) {
  const filled = levelRank(level) + 1;
  const label = LEVEL_LABELS[level as Level] ?? level;
  if (wide) {
    return (
      <div className={className}>
        <p className="flex items-center justify-between text-[12px]">
          <span className="text-muted">Autonomy</span>
          <span className="font-medium">{label}</span>
        </p>
        <div className="mt-1.5 grid grid-cols-5 gap-1" role="img" aria-label={`Autonomy: ${label}, step ${filled} of 5`}>
          {LEVELS.map((l, i) => (
            <span key={l} className={clsx("h-[3px] rounded-full", i < filled ? "bg-brand" : "bg-line-strong")} />
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className={clsx("flex items-center gap-2.5", className)}>
      <div className="flex gap-1" role="img" aria-label={`Autonomy: ${label}, ${filled} of 5`}>
        {LEVELS.map((l, i) => (
          <span key={l} className={clsx("h-1.5 w-5 rounded-full", i < filled ? (level === "autonomous" ? "bg-brand" : "bg-ink") : "bg-panel-2")} />
        ))}
      </div>
      {showLabel && <span className="text-[12px] text-muted">{label}</span>}
    </div>
  );
}
