import clsx from "clsx";
import { ChevronDown } from "lucide-react";
import Link from "next/link";

/** "Label Value ▾" pill that opens a menu of links (works without JavaScript). */
export function FilterChip({
  label,
  value,
  options,
  current,
}: {
  label: string;
  value: string;
  options: { label: string; href: string; active: boolean }[];
  current: string;
}) {
  return (
    <details key={current} className="group relative">
      <summary
        className={clsx(
          "flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-full bg-panel px-3 text-[12px] select-none hover:bg-panel-2 [&::-webkit-details-marker]:hidden",
        )}
      >
        <span className="text-muted">{label}</span>
        <span className="font-medium">{value}</span>
        <ChevronDown size={13} className="text-muted transition group-open:rotate-180" />
      </summary>
      <div className="absolute top-9 left-0 z-20 max-h-[320px] min-w-[180px] overflow-y-auto rounded-2xl bg-white p-1.5 shadow-pop">
        {options.map((o) => (
          <Link key={o.label} href={o.href} className={clsx("block rounded-xl px-3 py-2 text-[13px] whitespace-nowrap hover:bg-panel", o.active && "font-medium text-brand")}>
            {o.label}
          </Link>
        ))}
      </div>
    </details>
  );
}
