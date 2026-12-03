"use client";

import clsx from "clsx";
import { ArrowRight, Check, PackageCheck, X } from "lucide-react";
import Link from "next/link";
import { useTransition } from "react";

import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Button, Pill } from "@/components/ui";
import type { ReturnRequest } from "@/lib/api";
import { fmtDate, fmtTime } from "@/lib/format";
import { RETURN_STATUS } from "@/lib/returns";

import { approveReturnAction, receiveReturnAction, rejectReturnAction } from "./actions";

function Actions({ r }: { r: ReturnRequest }) {
  const [pending, start] = useTransition();
  const run = (fn: () => ReturnType<typeof approveReturnAction>, done: string, hint?: string) =>
    start(async () => {
      const res = await fn();
      toast(res.ok ? done : "Couldn't do that", res.ok ? hint : res.error);
    });
  if (r.status === "requested") {
    return (
      <div className="flex justify-end gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={pending}
          onClick={() =>
            run(() => approveReturnAction(r.id), `${r.number} approved`, "Buy the label on the return shipment to email it.")
          }
        >
          <Check size={14} /> Approve
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="text-bad hover:bg-bad-bg"
          disabled={pending}
          onClick={() => {
            const note = prompt(`Reject ${r.number}? Add a note for the buyer (optional):`, "");
            if (note !== null) run(() => rejectReturnAction(r.id, note), `${r.number} rejected`, "The buyer was emailed.");
          }}
        >
          <X size={14} /> Reject
        </Button>
      </div>
    );
  }
  if (r.status === "approved" || r.status === "label_created") {
    return (
      <div className="flex justify-end gap-2">
        {r.status === "approved" && r.return_shipment_id && (
          <Link
            href={`/shipments/${r.return_shipment_id}`}
            className="flex h-9 items-center gap-1.5 rounded-full bg-brand px-4 text-[12.5px] font-medium text-white hover:bg-brand-600"
          >
            Buy label <ArrowRight size={14} />
          </Link>
        )}
        <Button size="sm" disabled={pending} onClick={() => run(() => receiveReturnAction(r.id), `${r.number} received`)}>
          <PackageCheck size={14} /> Received
        </Button>
      </div>
    );
  }
  return null;
}

export function ReturnsTable({ items, canManage }: { items: ReturnRequest[]; canManage: boolean }) {
  const tz = useTimeZone();
  if (items.length === 0) {
    return (
      <div className="rounded-3xl bg-panel px-8 py-14 text-center">
        <p className="text-[15px] font-medium">Nothing here</p>
        <p className="mt-1 text-[13px] text-muted">
          Start a return from a delivered shipment, or share your return page with buyers.
        </p>
      </div>
    );
  }
  return (
    <div className="overflow-hidden rounded-3xl bg-panel p-1.5">
      <table className="w-full border-separate border-spacing-0 text-left">
        <thead>
          <tr className="eyebrow">
            <th className="py-4 pl-5 font-medium">Return</th>
            <th className="py-4 pr-4 font-medium">Buyer</th>
            <th className="py-4 pr-4 font-medium">Reason</th>
            <th className="py-4 pr-4 font-medium">Shipments</th>
            <th className="py-4 pr-4 font-medium">Status</th>
            {canManage && <th className="py-4 pr-5" />}
          </tr>
        </thead>
        <tbody>
          {items.map((r, i) => {
            const st = RETURN_STATUS[r.status]!;
            const td = clsx(
              "bg-white py-4 pr-4 align-middle",
              i === 0 && "first:rounded-tl-2xl last:rounded-tr-2xl",
              i === items.length - 1 && "first:rounded-bl-2xl last:rounded-br-2xl",
              i > 0 && "border-t border-line",
            );
            return (
              <tr key={r.id}>
                <td className={clsx(td, "pl-5")}>
                  <p className="font-medium whitespace-nowrap">{r.number}</p>
                  <p className="text-[12px] text-muted">
                    {fmtDate(r.created_at, tz)} · {fmtTime(r.created_at, tz)} · {r.requested_by === "buyer" ? "by buyer" : r.requested_by === "customer" ? "by customer, portal" : "by your team"}
                  </p>
                </td>
                <td className={td}>
                  <p className="text-[13px]">{r.buyer_name || "—"}</p>
                  <p className="max-w-[200px] truncate text-[12px] text-muted">{r.contact_email || r.buyer_city}</p>
                </td>
                <td className={td}>
                  <p className="text-[13px]">{r.reason_label}</p>
                  <p
                    className="max-w-[240px] truncate text-[12px] text-muted"
                    title={[r.items.map((it) => `${it.quantity} × ${it.title}`).join("\n"), r.notes].filter(Boolean).join("\n\n")}
                  >
                    {r.notes ? `“${r.notes}”` : r.items.map((it) => `${it.quantity} × ${it.title}`).join(", ")}
                  </p>
                </td>
                <td className={clsx(td, "text-[12.5px] whitespace-nowrap")}>
                  <Link href={`/shipments/${r.shipment_id}`} className="font-medium text-brand hover:underline">
                    {r.shipment_number}
                  </Link>
                  {r.return_shipment_id && (
                    <>
                      <span className="text-faint"> → </span>
                      <Link href={`/shipments/${r.return_shipment_id}`} className="font-medium text-brand hover:underline">
                        {r.return_shipment_number}
                      </Link>
                      {r.return_tracking_number && (
                        <span className="block font-mono text-[11.5px] text-muted">{r.return_tracking_number}</span>
                      )}
                    </>
                  )}
                </td>
                <td className={td}>
                  <Pill tone={st.tone}>{st.label}</Pill>
                  {r.return_shipment_status === "delivered" && r.status !== "received" && (
                    <p className="mt-1 text-[12px] text-ok">Carrier delivered it back</p>
                  )}
                  {r.decision_note && <p className="mt-1 max-w-[200px] truncate text-[12px] text-muted">{r.decision_note}</p>}
                </td>
                {canManage && (
                  <td className={clsx(td, "pr-5")}>
                    <Actions r={r} />
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
