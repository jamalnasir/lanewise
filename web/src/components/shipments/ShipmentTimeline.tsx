import clsx from "clsx";
import { AlertTriangle, Check, Clock3, Package, Truck, UserCheck, X } from "lucide-react";
import type { ReactNode } from "react";

import type { Shipment } from "@/lib/api";
import { fmtDay, fmtTime, readableStatus } from "@/lib/format";

type Ev = Shipment["events"][number];

function marker(e: Ev): { cls: string; icon: ReactNode } {
  if (/delay|late|exception|rebook/i.test(e.description)) return { cls: "bg-bad text-white", icon: <AlertTriangle size={11} strokeWidth={2.4} /> };
  switch (e.status) {
    case "delivered":
      return { cls: "bg-ok text-white", icon: <Check size={12} strokeWidth={3} /> };
    case "failed":
    case "cancelled":
      return { cls: "bg-bad text-white", icon: <X size={12} strokeWidth={3} /> };
    case "picked_up":
      return { cls: "bg-ok text-white", icon: <Package size={11} strokeWidth={2.4} /> };
    case "in_transit":
    case "out_for_delivery":
      return { cls: "bg-brand text-white", icon: <Truck size={11} strokeWidth={2.4} /> };
    case "assigned":
      return { cls: "bg-[#8b74f6] text-white", icon: <UserCheck size={11} strokeWidth={2.4} /> };
    default:
      return { cls: "bg-white text-muted border border-line-strong", icon: <Clock3 size={11} strokeWidth={2.4} /> };
  }
}

/** Every recorded event on the shipment, oldest first, ending with the expected delivery. */
export function ShipmentTimeline({ s, tz, tzLabel }: { s: Shipment; tz: string; tzLabel: string }) {
  const events = s.events;
  const open = !["delivered", "cancelled", "failed"].includes(s.status);
  return (
    <section className="rounded-3xl bg-panel p-5" aria-label="Shipment timeline">
      <header className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-medium">Shipment timeline</h2>
        <span className="eyebrow">All times {tzLabel}</span>
      </header>
      <ol className="relative flex flex-col gap-4">
        <span aria-hidden className="absolute top-3 bottom-3 left-[9px] w-px bg-line-strong" />
        {events.map((e) => {
          const m = marker(e);
          return (
            <li key={e.id} className="relative flex gap-3">
              <span className={clsx("z-[1] flex h-5 w-5 shrink-0 items-center justify-center rounded-full", m.cls)}>{m.icon}</span>
              <div className="min-w-0">
                <p className="num text-[12px] text-muted">
                  {fmtTime(e.occurred_at, tz)} · {fmtDay(e.occurred_at, tz)}
                </p>
                <p className="text-[13px]">{readableStatus(e.description)}</p>
                {e.location && <p className="truncate text-[12px] text-muted">{e.location}</p>}
              </div>
            </li>
          );
        })}
        {events.length === 0 && <li className="pl-8 text-[13px] text-muted">No events yet.</li>}
        {open && (
          <li className="relative flex gap-3">
            <span className="z-[1] flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-dashed border-faint bg-panel text-muted">
              <Clock3 size={11} />
            </span>
            <div className="min-w-0">
              <p className="num text-[12px] text-muted">{s.eta ? fmtTime(s.eta, tz) : "ETA not set"}</p>
              <p className="text-[13px] text-ink-2">
                Delivery at {s.destination_name || `${s.destination_city}, ${s.destination_region}`}
              </p>
              <p className="num text-[12px] text-muted">
                Expected · window {fmtTime(s.delivery_window_start, tz)}–{fmtTime(s.delivery_window_end, tz)}
              </p>
            </div>
          </li>
        )}
      </ol>
    </section>
  );
}
