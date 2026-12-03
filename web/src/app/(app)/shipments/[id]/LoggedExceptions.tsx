import clsx from "clsx";
import { TriangleAlert } from "lucide-react";

import { ResolveButton } from "@/components/exceptions/ResolveButton";
import { Panel } from "@/components/ui";
import type { ReportedT } from "@/lib/api";
import { fmtDateWith } from "@/lib/format";

const TYPE: Record<string, string> = {
  delay: "Delay",
  temperature: "Temperature",
  damage: "Damage",
  shortage: "Shortage",
  breakdown: "Breakdown",
  other: "Exception",
};

/** Open exceptions logged for this shipment: by people, or by the warehouse when the label was
 *  bought for stock that wasn't on the shelves. Each can be marked resolved here. */
export function LoggedExceptions({ items, canAct, tz }: { items: ReportedT[]; canAct: boolean; tz: string }) {
  if (!items.length) return null;
  return (
    <Panel className="space-y-3 p-5">
      <p className="eyebrow flex items-center gap-2">
        <TriangleAlert size={13} /> Open exceptions · {items.length}
      </p>
      <ul className="space-y-2">
        {items.map((r) => (
          <li
            key={r.id}
            className={clsx("rounded-xl px-3 py-2.5 text-[12.5px]", r.severity === "critical" || r.severity === "high" ? "bg-bad-bg" : "bg-warn-bg")}
          >
            <p className="font-medium">
              {TYPE[r.type] ?? r.type}
              <span className="font-normal text-muted"> · {r.severity}</span>
            </p>
            <p className="mt-0.5 text-ink-2">{r.description}</p>
            <p className="mt-1 flex items-center justify-between gap-2 text-[11.5px] text-muted">
              <span>
                {r.reported_by || "Logged"} · {fmtDateWith(r.created_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
              </span>
              {canAct && <ResolveButton id={r.id} label={TYPE[r.type] ?? "Exception"} />}
            </p>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
