import clsx from "clsx";
import { ArrowRight, MapPin } from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { TabLink } from "@/components/ui";
import { api, getMe, type BookingRequestPageT, type BookingRequestT, type Me } from "@/lib/api";
import { fmtDateWith, fmtInt, fmtWindow } from "@/lib/format";
import { canOperate } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { RequestActions } from "./RequestActions";

export const metadata = { title: "Booking requests" };

const VIEWS = [
  { key: "pending", label: "To review" },
  { key: "booked", label: "Booked" },
  { key: "declined", label: "Declined" },
  { key: "all", label: "All" },
] as const;
const STATUS: Record<string, string> = { pending: "To review", booked: "Booked", declined: "Declined", cancelled: "Withdrawn" };

function Stop({ label, s, tz }: { label: string; s: BookingRequestT["pickup"]; tz: string }) {
  return (
    <div className="flex gap-2 text-[12.5px] leading-snug">
      <MapPin size={14} className="mt-0.5 shrink-0 text-muted" />
      <p>
        <span className="eyebrow block">{label}</span>
        <span className="font-medium">{s.name}</span>
        {s.contact && <span className="text-muted"> · {s.contact}</span>}
        <span className="block text-ink-2">
          {s.line1}, {s.city}, {s.region} {s.postal_code}
        </span>
        <span className="num block text-muted">
          {fmtDateWith(s.window_start, tz, { weekday: "short", month: "short", day: "numeric" })}, {fmtWindow(s.window_start, s.window_end, tz)}
        </span>
      </p>
    </div>
  );
}

export default async function BookingRequestsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const sp = await searchParams;
  const status = VIEWS.some((v) => v.key === sp.status) ? sp.status! : "pending";
  const tz = await getTimeZone();
  let me: Me;
  let page: BookingRequestPageT;
  try {
    [me, page] = await Promise.all([getMe(), api.bookingRequests({ status, limit: 100 })]);
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Shipments" title="Booking requests" back="/shipments" />
        <ApiErrorState error={e} />
      </>
    );
  }
  const canAct = canOperate(me.role);
  return (
    <>
      <Topbar
        breadcrumb="Shipments"
        title="Booking requests"
        subtitle="Shipments customers asked for from the customer portal. Booking one creates it exactly as asked; decline with a note they'll see."
        back="/shipments"
      />
      <nav className="mb-5 flex flex-wrap gap-x-7 border-b border-line" aria-label="Request views">
        {VIEWS.map((v) => (
          <TabLink
            key={v.key}
            href={`/shipments/requests${v.key === "pending" ? "" : `?status=${v.key}`}`}
            active={status === v.key}
            count={v.key === "pending" ? fmtInt(page.pending) : undefined}
          >
            {v.label}
          </TabLink>
        ))}
      </nav>
      {page.items.length === 0 ? (
        <p className="rounded-3xl bg-panel p-8 text-center text-[13px] text-muted">
          {status === "pending" ? "Nothing to review. New requests from the customer portal show up here." : "No requests here."}
        </p>
      ) : (
        <ul className="space-y-3">
          {page.items.map((r) => (
            <li key={r.id} className="rounded-3xl bg-panel p-1.5">
              <div className="grid gap-4 rounded-2xl bg-white p-5 lg:grid-cols-[200px_minmax(0,1fr)_minmax(0,1fr)] xl:grid-cols-[220px_minmax(0,1fr)_minmax(0,1fr)_auto]">
                <div className="space-y-1 text-[12.5px]">
                  <p className="text-[14px] font-medium">
                    {r.number}
                    <span
                      className={clsx(
                        "ml-2 rounded-full px-2 py-0.5 text-[11.5px] font-medium",
                        r.status === "pending" ? "bg-warn-bg text-warn" : r.status === "booked" ? "bg-ok-bg text-ok" : "bg-panel-2 text-ink-2",
                      )}
                    >
                      {STATUS[r.status] ?? r.status}
                    </span>
                  </p>
                  <Link href={`/customers/${r.customer_id}`} className="block font-medium text-brand hover:underline">
                    {r.customer_name}
                  </Link>
                  <p className="text-muted">
                    {r.requested_by_name} · {fmtDateWith(r.created_at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                  </p>
                  {r.customer_reference && <p className="text-muted">Ref {r.customer_reference}</p>}
                  <p className="num text-ink-2">
                    {r.pallets ? `${r.pallets} pallets · ` : ""}
                    {fmtInt(r.weight_lb)} lb{r.commodity ? ` · ${r.commodity}` : ""}
                  </p>
                </div>
                <Stop label="Pickup" s={r.pickup} tz={tz} />
                <div className="space-y-2">
                  <Stop label="Delivery" s={r.delivery} tz={tz} />
                  {r.notes && <p className="rounded-xl bg-panel px-3 py-2 text-[12.5px] text-ink-2">{r.notes}</p>}
                </div>
                <div className="flex flex-wrap items-center justify-end gap-3 lg:col-span-3 xl:col-span-1 xl:flex-col xl:items-end xl:justify-between">
                  {r.status === "pending" && canAct && <RequestActions id={r.id} number={r.number} />}
                  {r.shipment_id && (
                    <Link href={`/shipments/${r.shipment_id}`} className="flex items-center gap-1 text-[13px] font-medium text-brand hover:underline">
                      {r.shipment_number} <ArrowRight size={14} />
                    </Link>
                  )}
                  {r.decision_note && <p className="max-w-[260px] text-right text-[12px] text-muted">“{r.decision_note}”</p>}
                  {r.decided_by_name && r.status !== "pending" && <p className="text-[11.5px] text-faint">{r.decided_by_name}</p>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
