import clsx from "clsx";
import { Check, ChevronDown } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

export type ChipOption = { label: string; href: string; active: boolean; hint?: ReactNode };

/**
 * A compact "Label Value ▾" pill that opens a list of links, like the reference's filter chips.
 * Works without client JS: each option is a link that rewrites the URL.
 */
export function FilterChip({
  label,
  value,
  options,
  align = "left",
  up = false,
  className,
}: {
  label: string;
  value: ReactNode;
  options: ChipOption[];
  align?: "left" | "right";
  /** Open the menu above the chip (for chips near the bottom of the page). */
  up?: boolean;
  className?: string;
}) {
  const current = options.find((o) => o.active)?.label ?? "";
  return (
    // Keyed by the current value so the menu closes after navigating.
    <details key={current} className={clsx("group relative", className)}>
      <summary className="flex h-8 cursor-pointer list-none items-center gap-2 rounded-lg border border-line bg-white px-3 text-[12px] whitespace-nowrap select-none hover:bg-panel-2 group-open:bg-panel-2 [&::-webkit-details-marker]:hidden">
        <span className="text-muted">{label}</span>
        <span className="max-w-[180px] truncate font-medium">{value}</span>
        <ChevronDown size={13} className="text-muted transition group-open:rotate-180" />
      </summary>
      <div
        className={clsx(
          "absolute z-30 max-h-[320px] min-w-[200px] overflow-y-auto rounded-2xl border border-line bg-white p-1.5 shadow-pop",
          align === "right" ? "right-0" : "left-0",
          up ? "bottom-9" : "top-9",
        )}
      >
        {options.map((o) => (
          <Link
            key={o.href}
            href={o.href}
            className={clsx("flex items-center gap-2 rounded-xl px-3 py-2 text-[13px] hover:bg-panel", o.active && "font-medium")}
          >
            <span className="flex-1 truncate">{o.label}</span>
            {o.hint && <span className="num text-[12px] text-muted">{o.hint}</span>}
            {o.active && <Check size={14} className="text-brand" />}
          </Link>
        ))}
      </div>
    </details>
  );
}
