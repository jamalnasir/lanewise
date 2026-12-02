import clsx from "clsx";
import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { AgentOrb, Avatar, CompanyMark, RiskMeter, shipmentDriverPhoto, StatusPill } from "@/components/ui";
import type { Shipment } from "@/lib/api";
import { fmtTime, fmtWindow } from "@/lib/format";

// Board columns follow a load through its life; each holds the statuses it covers.
const COLUMNS: { key: string; label: string; statuses: string[]; dot: string }[] = [
  { key: "planned", label: "Booked", statuses: ["draft", "booked", "assigned"], dot: "bg-faint" },
  { key: "moving", label: "On the road", statuses: ["picked_up", "in_transit"], dot: "bg-brand" },
  { key: "last_mile", label: "Out for delivery", statuses: ["out_for_delivery"], dot: "bg-[#7c5cff]" },
  { key: "exceptions", label: "Exceptions", statuses: ["failed"], dot: "bg-bad" },
  { key: "done", label: "Delivered", statuses: ["delivered"], dot: "bg-ok" },
];

/** The filtered shipments as cards in status columns (up to the loaded page of shipments). */
export function ShipmentsBoard({ items, tz, flagged, total }: { items: Shipment[]; tz: string; flagged: Record<string, string>; total: number }) {
  return (
    <div>
      <div className="grid grid-cols-5 gap-3">
        {COLUMNS.map((col) => {
          const cards = items.filter((s) => col.statuses.includes(s.status));
          return (
            <section key={col.key} className="flex min-h-[420px] flex-col rounded-2xl bg-panel p-2.5">
              <header className="flex items-center gap-2 px-1.5 pt-1 pb-2.5">
                <span className={clsx("h-2 w-2 rounded-full", col.dot)} />
                <p className="text-[13px] font-medium">{col.label}</p>
                <span className="num rounded-full bg-white px-2 py-px text-[11px] text-muted">{cards.length}</span>
              </header>
              <ul className="flex-1 space-y-2 overflow-y-auto">
                {cards.map((s) => (
                  <li key={s.id}>
                    <Link href={`/shipments/${s.id}`} className="block rounded-xl bg-white p-3 transition hover:shadow-card">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-medium">{s.number}</span>
                        {flagged[s.number] && (
                          <span title={`${flagged[s.number]} has a suggestion`}>
                            <AgentOrb size={16} />
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 flex items-center gap-1.5 truncate text-[12px]">
                        <CompanyMark name={s.customer_name} size={18} />
                        <span className="truncate">{s.customer_name}</span>
                      </p>
                      <p className="mt-1.5 flex items-center gap-1 truncate text-[12px] text-ink-2">
                        {s.origin_city} <ArrowRight size={11} className="shrink-0 text-muted" /> {s.destination_city}
                      </p>
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <StatusPill {...s} />
                        <RiskMeter level={s.risk_level} />
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-2 border-t border-line pt-2 text-[12px]">
                        <span className="flex min-w-0 items-center gap-1.5 truncate text-muted">
                          {s.driver_name ? <Avatar name={s.driver_name} size={18} src={shipmentDriverPhoto(s)} /> : null}
                          <span className="truncate">{s.driver_name || "Unassigned"}</span>
                        </span>
                        <span className={clsx("num shrink-0", s.delay_minutes > 0 ? "text-bad" : "text-ink-2")} title={`Window ${fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}`}>
                          {s.status === "delivered" ? "Delivered" : `ETA ${fmtTime(s.eta, tz)}`}
                        </span>
                      </div>
                    </Link>
                  </li>
                ))}
                {cards.length === 0 && <li className="px-2 py-6 text-center text-[12px] text-muted">None</li>}
              </ul>
            </section>
          );
        })}
      </div>
      {total > items.length && (
        <p className="mt-3 text-[12px] text-muted">
          Showing the first {items.length} of {total} shipments in these filters. Narrow the filters to see the rest.
        </p>
      )}
    </div>
  );
}
