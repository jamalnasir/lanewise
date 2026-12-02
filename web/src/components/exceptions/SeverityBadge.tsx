import clsx from "clsx";

const STYLE: Record<string, { chip: string; dot: string }> = {
  critical: { chip: "bg-bad-bg text-[#c22427]", dot: "bg-[#c22427]" },
  high: { chip: "bg-bad-bg text-[#c22427]", dot: "bg-[#c22427]" },
  medium: { chip: "bg-warn-bg text-warn", dot: "bg-[#f59e0b]" },
  low: { chip: "bg-panel-2 text-ink-2", dot: "bg-faint" },
};

/** Small square-cornered severity tag with a square dot, as on the reference. */
export function SeverityBadge({ severity }: { severity: string }) {
  const s = STYLE[severity] ?? STYLE.low!;
  return (
    <span className={clsx("inline-flex h-[22px] items-center gap-2 rounded-[6px] px-2 text-[11px] font-medium tracking-[0.055em] uppercase", s.chip)}>
      <span className={clsx("size-1.5 rounded-[2px]", s.dot)} />
      {severity}
    </span>
  );
}
