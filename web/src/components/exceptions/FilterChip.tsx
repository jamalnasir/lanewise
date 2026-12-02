import clsx from "clsx";
import { ChevronDown } from "lucide-react";
import Link from "next/link";

export type ChipOption = { label: string; href: string; active: boolean; count?: number };

/** A compact "Label Value ▾" chip that opens a list of links (no client JS needed). */
export function FilterChip({
  label,
  value,
  options,
  align = "left",
  up,
}: {
  label: string;
  value: string;
  options: ChipOption[];
  align?: "left" | "right";
  up?: boolean;
}) {
  return (
    <details key={value} className="group relative">
      <summary className="flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-full border border-line bg-white px-3 text-[12px] select-none hover:bg-panel [&::-webkit-details-marker]:hidden">
        <span className="text-muted">{label}</span>
        <span className="font-medium">{value}</span>
        <ChevronDown size={13} className="text-muted transition group-open:rotate-180" />
      </summary>
      <div
        className={clsx(
          "absolute z-20 min-w-[200px] rounded-2xl bg-white p-1.5 shadow-pop",
          align === "right" ? "right-0" : "left-0",
          up ? "bottom-9" : "top-9",
        )}
      >
        {options.map((o) => (
          <Link
            key={o.label}
            href={o.href}
            className={clsx("flex items-center justify-between gap-4 rounded-xl px-3 py-2 text-[13px] hover:bg-panel", o.active && "font-medium text-brand")}
          >
            {o.label}
            {o.count !== undefined && <span className="num text-[12px] text-muted">{o.count}</span>}
          </Link>
        ))}
      </div>
    </details>
  );
}
