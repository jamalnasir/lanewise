import clsx from "clsx";
import { MapPin } from "lucide-react";
import Link from "next/link";

import { Avatar, StatusPill } from "@/components/ui";
import type { Shipment } from "@/lib/api";
import { fmtTime } from "@/lib/format";

/** One moving load in the "On the road" list (the reference's vehicle card). */
export function LoadCard({ s, href, selected, progress, tz }: { s: Shipment; href: string; selected: boolean; progress: number; tz: string }) {
  const pc = Math.round(progress * 100);
  const late = s.delay_minutes > 0;
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={selected ? "true" : undefined}
      className={clsx(
        "flex flex-col gap-3 rounded-[20px] p-4 transition",
        selected ? "bg-white shadow-[inset_0_0_0_1.5px_var(--color-brand)]" : "bg-panel hover:bg-panel-2",
      )}
    >
      <div className="flex gap-3">
        <Avatar name={s.driver_name || s.number} size={36} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="truncate text-[13px] leading-[18px] font-medium">{s.driver_name || "No driver"}</p>
          <p className="truncate text-[12px] leading-4 text-muted">
            {s.vehicle_label ? `${s.vehicle_label.split(" · ")[0]} · ` : ""}
            {s.number}
          </p>
        </div>
        <p className="flex shrink-0 flex-col items-end text-[12px] leading-4">
          <span className="num font-medium" title="Estimated time of arrival">
            ETA {fmtTime(s.eta, tz)}
          </span>
          <span className={clsx("num", late ? "text-bad" : "text-ok")}>{late ? `+${s.delay_minutes} min` : "On plan"}</span>
        </p>
      </div>
      <div className="flex items-center justify-between gap-3">
        <StatusPill {...s} />
        <p className="flex min-w-0 items-center gap-1 text-[12px] text-ink-2">
          <MapPin size={12} className="shrink-0 text-muted" />
          <span className="truncate">{s.destination_city}</span>
        </p>
      </div>
      <div className="flex items-center gap-2">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-panel-2" title="Progress by schedule (estimated)">
          <div className={clsx("h-full rounded-full", late ? "bg-bad" : "bg-brand")} style={{ width: `${pc}%` }} />
        </div>
        <span className="num text-[12px] font-medium text-ink-2">{pc}%</span>
      </div>
    </Link>
  );
}
