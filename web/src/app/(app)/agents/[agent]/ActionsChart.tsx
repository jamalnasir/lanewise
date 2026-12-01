import type { AgentDetail } from "@/lib/api";

const W = 900;
const H = 64;
const BOTTOM = 0;

const dayLabel = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** Agent actions per day, last 30 days, as compact bars: automatic (black) with the ones that
 *  needed approval stacked on top (brand). Today is the last, shaded bar. Hover for numbers. */
export function ActionsChart({ days }: { days: AgentDetail["days"] }) {
  const max = Math.max(1, ...days.map((d) => d.automatic + d.needed_approval));
  const innerH = H - BOTTOM - 4;
  const step = W / days.length;
  const bar = Math.max(6, step * 0.7);
  const h = (v: number) => (v / max) * innerH;
  const total = days.reduce((n, d) => n + d.automatic + d.needed_approval, 0);
  const labelAt = new Set([0, 7, 14, 21]);

  return (
    <figure>
      <figcaption className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="text-[15px] font-medium">Agent actions per day · last 30 days</span>
        <span className="flex items-center gap-1.5 text-[12px] text-ink-2">
          <span className="h-2 w-2 rounded-sm bg-ink" /> Automatic
        </span>
        <span className="flex items-center gap-1.5 text-[12px] text-ink-2">
          <span className="h-2 w-2 rounded-sm bg-brand" /> Needed approval
        </span>
        <span className="ml-auto text-[12px] text-muted">{total} in 30 days</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Agent actions per day over the last 30 days, ${total} in total`}>
        {days.map((d, i) => {
          const x = i * step + (step - bar) / 2;
          const today = i === days.length - 1;
          const base = H - BOTTOM;
          const autoH = h(d.automatic);
          const apprH = h(d.needed_approval);
          return (
            <g key={d.day} className="group">
              <title>{`${today ? "Today, so far" : dayLabel(d.day)} · actions ${d.automatic + d.needed_approval} · needed approval ${d.needed_approval}`}</title>
              <rect x={i * step + 1} y={0} width={step - 2} height={base} rx={4} className={today ? "fill-panel-2" : "fill-transparent group-hover:fill-white"} />
              {autoH > 0 && <rect x={x} y={base - autoH} width={bar} height={autoH} rx={1.5} className="fill-ink" />}
              {apprH > 0 && <rect x={x} y={base - autoH - apprH - (autoH > 0 ? 2 : 0)} width={bar} height={apprH} rx={1.5} className="fill-brand" />}
              {d.automatic + d.needed_approval === 0 && <rect x={x} y={base - 2} width={bar} height={2} rx={1} className="fill-line-strong" />}
            </g>
          );
        })}
      </svg>
      {/* Date labels in HTML so they stay 11px however wide the chart is. */}
      <div className="relative mt-1 h-4 text-[11px] text-muted">
        {days.map((d, i) =>
          labelAt.has(i) || i === days.length - 1 ? (
            <span
              key={d.day}
              className={i === days.length - 1 ? "absolute right-0 font-medium text-ink" : "absolute"}
              style={i === days.length - 1 ? undefined : { left: `${(i / days.length) * 100}%` }}
            >
              {i === days.length - 1 ? "Today" : dayLabel(d.day)}
            </span>
          ) : null,
        )}
      </div>
      <table className="sr-only">
        <caption>Agent actions per day, last 30 days</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Automatic</th>
            <th scope="col">Needed approval</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.day}>
              <th scope="row">{d.day}</th>
              <td>{d.automatic}</td>
              <td>{d.needed_approval}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
