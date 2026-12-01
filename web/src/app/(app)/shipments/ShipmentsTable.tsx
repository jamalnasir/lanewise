"use client";

import clsx from "clsx";
import { ArrowDownWideNarrow, Check, Download, MoreHorizontal, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Avatar, CompanyMark, RiskMeter, StatusPill } from "@/components/ui";
import type { Shipment } from "@/lib/api";
import { fmtInt, fmtTime, fmtWindow } from "@/lib/format";

function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) {
  return (
    <button
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      className={clsx(
        "flex h-[22px] w-[22px] items-center justify-center rounded-[7px] border-[1.5px] transition-colors",
        checked ? "border-brand bg-brand text-white" : "border-line-strong bg-white hover:border-faint",
      )}
    >
      {checked && <Check size={14} strokeWidth={3} />}
    </button>
  );
}

function SortHead({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {children}
      <ArrowDownWideNarrow size={13} className="text-faint" />
    </span>
  );
}

export function ShipmentsTable({ items }: { items: Shipment[] }) {
  const tz = useTimeZone();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const all = items.length > 0 && selected.size === items.length;
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /** Downloads the selected shipments as a CSV file (opens in Excel or Sheets). */
  const exportCsv = () => {
    const rows = items.filter((s) => selected.has(s.id));
    const columns: [string, (s: Shipment) => string | number | null][] = [
      ["Shipment", (s) => s.number],
      ["Status", (s) => s.status],
      ["Customer", (s) => s.customer_name],
      ["Reference", (s) => s.customer_reference],
      ["Pickup", (s) => `${s.origin_city}, ${s.origin_region}`],
      ["Delivery", (s) => `${s.destination_city}, ${s.destination_region}`],
      ["Delivery window start", (s) => s.delivery_window_start],
      ["Delivery window end", (s) => s.delivery_window_end],
      ["ETA", (s) => s.eta],
      ["Carrier", (s) => s.carrier],
      ["Service", (s) => s.service],
      ["Tracking number", (s) => s.tracking_number],
      ["Weight lb", (s) => s.weight_lb],
      ["Pallets", (s) => s.pallets],
      ["Driver", (s) => s.driver_name],
      ["Risk", (s) => s.risk_level],
      ["Delay minutes", (s) => s.delay_minutes],
    ];
    const cell = (v: string | number | null) => {
      const text = v === null ? "" : String(v);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const csv = [columns.map(([h]) => h), ...rows.map((s) => columns.map(([, get]) => get(s)))]
      .map((r) => r.map(cell).join(","))
      .join("\r\n");
    const url = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `shipments-${new Date().toISOString().slice(0, 10)}.csv` });
    a.click();
    URL.revokeObjectURL(url);
    toast(`Exported ${rows.length} shipment${rows.length === 1 ? "" : "s"}`);
  };

  return (
    <div className="relative">
      <div className="overflow-hidden rounded-3xl bg-panel p-1.5">
        <table className="w-full border-separate border-spacing-0 text-left">
          <thead>
            <tr className="eyebrow">
              <th className="w-14 py-4 pl-5">
                <Checkbox
                  checked={all}
                  label="Select all"
                  onChange={() => setSelected(all ? new Set() : new Set(items.map((s) => s.id)))}
                />
              </th>
              <th className="py-4 font-medium"><SortHead>Shipment</SortHead></th>
              <th className="py-4 font-medium">Customer</th>
              <th className="py-4 font-medium">Route</th>
              <th className="py-4 font-medium">Driver</th>
              <th className="py-4 font-medium"><SortHead>Status</SortHead></th>
              <th className="py-4 font-medium"><SortHead>ETA</SortHead></th>
              <th className="py-4 font-medium"><SortHead>Risk</SortHead></th>
              <th className="w-12 py-4 pr-4 text-right">
                <SlidersHorizontal size={15} className="ml-auto text-faint" />
              </th>
            </tr>
          </thead>
          <tbody className="bg-white [&>tr:first-child>td:first-child]:rounded-tl-2xl [&>tr:first-child>td:last-child]:rounded-tr-2xl [&>tr:last-child>td:first-child]:rounded-bl-2xl [&>tr:last-child>td:last-child]:rounded-br-2xl">
            {items.map((s) => {
              const isSel = selected.has(s.id);
              const late = s.delay_minutes > 0 || s.status === "failed";
              const risky = s.risk_level !== "low" && s.status !== "delivered";
              return (
                <tr key={s.id} className={clsx("group text-[14.5px] transition-colors", isSel ? "bg-brand-50" : "hover:bg-[#fafafb]")}>
                  <td className="border-b border-line py-4 pl-5">
                    <Checkbox checked={isSel} label={`Select ${s.number}`} onChange={() => toggle(s.id)} />
                  </td>
                  <td className="border-b border-line py-4 pr-4">
                    <Link href={`/shipments/${s.id}`} className="font-mono text-[14px] font-medium hover:text-brand hover:underline">
                      {s.number}
                    </Link>
                    <p className="num text-[13px] text-muted">
                      {s.pallets} pallets · {fmtInt(s.weight_lb)} lb
                    </p>
                  </td>
                  <td className="border-b border-line py-4 pr-4">
                    <div className="flex items-center gap-3">
                      <CompanyMark name={s.customer_name} />
                      <span className="font-medium">{s.customer_name}</span>
                    </div>
                  </td>
                  <td className="border-b border-line py-4 pr-4">
                    <p>
                      {s.origin_city}, {s.origin_region} <span className="px-1 text-faint">→</span> {s.destination_city}, {s.destination_region}
                    </p>
                    <p className="text-[13px] text-muted">
                      {s.route_label} · {s.distance_mi} mi
                    </p>
                  </td>
                  <td className="border-b border-line py-4 pr-4">
                    {s.driver_name ? (
                      <div className="flex items-center gap-3">
                        <Avatar name={s.driver_name} size={34} />
                        <div className="leading-tight">
                          <p className="font-medium">{s.driver_name}</p>
                          <p className="text-[13px] text-muted">{s.vehicle_label}</p>
                        </div>
                      </div>
                    ) : (
                      <span className="text-[13.5px] font-medium text-brand">Unassigned · 2 AI matches</span>
                    )}
                  </td>
                  <td className="border-b border-line py-4 pr-4">
                    <StatusPill {...s} />
                  </td>
                  <td className="border-b border-line py-4 pr-4">
                    <p className={clsx("num font-medium", late ? "text-bad" : risky ? "text-warn" : "")}>{fmtTime(s.eta, tz)}</p>
                    <p className="num text-[13px] text-muted">
                      {s.status === "delivered" ? "POD signed" : `Window ${fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}`}
                    </p>
                  </td>
                  <td className="border-b border-line py-4 pr-4">
                    <RiskMeter level={s.risk_level} />
                  </td>
                  <td className="border-b border-line py-4 pr-4 text-right">
                    <button className="rounded-full p-1.5 text-faint hover:bg-panel hover:text-ink" aria-label={`Actions for ${s.number}`}>
                      <MoreHorizontal size={18} />
                    </button>
                  </td>
                </tr>
              );
            })}
            {items.length === 0 && (
              <tr>
                <td colSpan={9} className="rounded-2xl py-16 text-center text-muted">
                  No shipments match these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {selected.size > 0 && (
        <div className="sticky bottom-6 z-20 mx-auto mt-4 flex w-fit items-center gap-1.5 rounded-2xl bg-ink p-2 text-[14px] text-white shadow-pop">
          <span className="px-3 font-medium">{selected.size} selected</span>
          <span className="h-5 w-px bg-white/15" />
          <button onClick={exportCsv} className="flex items-center gap-2 rounded-xl px-3.5 py-2 hover:bg-white/10">
            <Download size={15} /> Export CSV
          </button>
          <button onClick={() => setSelected(new Set())} className="flex items-center gap-2 rounded-xl px-3.5 py-2 text-white/70 hover:bg-white/10">
            Clear
          </button>
        </div>
      )}
    </div>
  );
}
