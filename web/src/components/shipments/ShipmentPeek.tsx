import { ArrowRight, MapPin, X } from "lucide-react";
import Link from "next/link";

import { RiskMeter, StatusPill } from "@/components/ui";
import { api, type Shipment } from "@/lib/api";
import { fmtDateWith, fmtInt, fmtTime, fmtWindow } from "@/lib/format";

import { PeekKeys } from "./PeekKeys";

type Step = { text: string; href: string; label: string };

/** The one obvious next step for a load, from its own facts. None for a load that's done. */
function nextStep(s: Shipment, canDispatch: boolean): Step | null {
  const full = `/shipments/${s.id}`;
  if (s.status === "failed") return { text: "The delivery failed. Arrange a redelivery and tell the customer.", href: full, label: "Open shipment" };
  if (["delivered", "cancelled"].includes(s.status)) return null;
  if (!s.driver_id && canDispatch) return { text: "No driver yet. Assign a driver and truck.", href: `/dispatch?queue=all&selected=${s.id}`, label: "Assign in Dispatch" };
  if (s.delay_minutes > 0)
    return {
      text: `Running ${s.delay_minutes} min late. Let ${s.destination_contact || s.destination_name || "the receiver"} know the new arrival time.`,
      href: full,
      label: "Share the ETA",
    };
  if (s.risk_level !== "low") return { text: "May miss its window. Check why below, and warn the receiver if needed.", href: full, label: "Open shipment" };
  if (s.status === "draft") return { text: "Still a draft. Finish booking it.", href: full, label: "Open shipment" };
  return null;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 py-1.5 text-[13px]">
      <dt className="w-24 shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 flex-1">{children}</dd>
    </div>
  );
}

/**
 * A shipment opened beside the list: status, the next step, and the facts a dispatcher
 * checks most. Everything else stays on the full page, one click away.
 */
export async function ShipmentPeek({ id, closeHref, tz, canDispatch }: { id: string; closeHref: string; tz: string; canDispatch: boolean }) {
  let s: Shipment;
  try {
    s = await api.shipment(id);
  } catch {
    return null;
  }
  const atRisk = s.risk_level !== "low" && !["delivered", "cancelled", "failed"].includes(s.status);
  const reasons = atRisk ? await api.shipmentRiskReasons(id).catch(() => null) : null;
  const step = nextStep(s, canDispatch);
  const last = [...s.events].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))[0];
  const lateChance = s.late_probability ? Math.round(Number(s.late_probability) * 100) : null;

  return (
    <aside
      aria-label={`Shipment ${s.number}`}
      className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[420px] flex-col border-l border-line bg-white shadow-pop"
    >
      <PeekKeys closeHref={closeHref} />
      <header className="flex items-start gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0 flex-1">
          <p className="text-[12px] text-muted">{s.customer_name}</p>
          <h2 className="text-[18px] font-semibold">{s.number}</h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <StatusPill status={s.status} risk_level={s.risk_level} delay_minutes={s.delay_minutes} status_note={s.status_note} />
            {s.eta && !["delivered", "cancelled", "failed"].includes(s.status) && <span className="text-[12px] text-muted">ETA {fmtTime(s.eta, tz)}</span>}
          </div>
        </div>
        <Link href={closeHref} scroll={false} aria-label="Close" className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-panel" title="Close (Esc)">
          <X size={18} />
        </Link>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {step && (
          <div className="mb-4 rounded-xl bg-brand-50 p-3.5">
            <p className="text-[12px] font-semibold text-brand-600">Next step</p>
            <p className="mt-0.5 text-[13px] text-ink">{step.text}</p>
            <Link href={step.href} className="mt-2.5 inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3 text-[12px] font-medium text-white hover:bg-brand-600">
              {step.label} <ArrowRight size={13} />
            </Link>
          </div>
        )}

        <p className="flex items-center gap-1.5 text-[14px] font-medium">
          <MapPin size={14} className="text-faint" /> {s.origin_city} → {s.destination_city}
        </p>
        <p className="mb-3 text-[12px] text-muted">{fmtInt(s.distance_mi)} mi · {s.equipment || "Freight"}</p>

        <dl className="divide-y divide-line border-y border-line">
          <Row label="Pickup">{fmtWindow(s.pickup_window_start, s.pickup_window_end, tz)}</Row>
          <Row label="Delivery">{fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}</Row>
          <Row label="Driver">{s.driver_name || <span className="text-muted">Not assigned</span>}</Row>
          <Row label="Truck">{s.vehicle_label || <span className="text-muted">Not assigned</span>}</Row>
          <Row label="Load">
            {fmtInt(s.pallets)} pallet{s.pallets === 1 ? "" : "s"} · {fmtInt(s.weight_lb)} lb
          </Row>
          {s.tracking_number && (
            <Row label="Label">
              {s.carrier} · <span className="font-mono text-[12px]">{s.tracking_number}</span>
            </Row>
          )}
          <Row label="Risk">
            <span className="flex items-center gap-2">
              <RiskMeter level={s.risk_level} />
              {lateChance !== null && <span className="text-[12px] text-muted">{lateChance}% chance of arriving late (prediction)</span>}
            </span>
          </Row>
        </dl>

        {reasons && reasons.reasons.length > 0 && (
          <section className="mt-4">
            <h3 className="text-[13px] font-semibold">Why it&apos;s at risk</h3>
            <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-4 text-[13px] text-ink-2">
              {reasons.reasons.slice(0, 3).map((r) => (
                <li key={r.text}>{r.text}</li>
              ))}
            </ul>
          </section>
        )}

        {last && (
          <section className="mt-4">
            <h3 className="text-[13px] font-semibold">Latest update</h3>
            <p className="mt-1 text-[13px] text-ink-2">{last.description}</p>
            <p className="text-[12px] text-muted">
              {fmtDateWith(last.occurred_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
              {last.location ? ` · ${last.location}` : ""}
            </p>
          </section>
        )}
      </div>

      <footer className="flex items-center gap-2 border-t border-line px-5 py-3">
        <Link href={`/shipments/${s.id}`} className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-line-strong text-[13px] font-medium hover:bg-panel">
          Open full page <ArrowRight size={14} />
        </Link>
        {["picked_up", "in_transit", "out_for_delivery"].includes(s.status) && (
          <Link href={`/tracking?selected=${s.id}`} className="inline-flex h-9 items-center rounded-lg px-3 text-[13px] font-medium text-brand hover:bg-brand-50">
            Track
          </Link>
        )}
      </footer>
    </aside>
  );
}
