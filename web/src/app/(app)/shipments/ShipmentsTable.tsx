"use client";

import clsx from "clsx";
import { ArrowDown, ArrowRight, ArrowUp, ArrowUpDown, Check, Download } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { RowMenu } from "@/components/shipments/RowMenu";
import { AgentOrb, Avatar, CompanyMark, RiskMeter, shipmentDriverPhoto, StatusPill } from "@/components/ui";
import type { Shipment } from "@/lib/api";
import { fmtInt, fmtTime, fmtWindow } from "@/lib/format";
import { csvFilename, shipmentsCsv } from "@/lib/shipments-csv";

function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) {
  return (
    <button
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      className={clsx(
        "flex h-4 w-4 items-center justify-center rounded-[5px] border transition-colors",
        checked ? "border-brand bg-brand text-white" : "border-line-strong bg-white hover:border-faint",
      )}
    >
      {checked && <Check size={11} strokeWidth={3.2} />}
    </button>
  );
}

type SortKey = "number" | "status" | "eta" | "risk";
export type SortState = { key: string; order: "asc" | "desc"; hrefs: Record<SortKey, string> };

/** A header that sorts the list when clicked (a link, so it works without JS). */
function SortHeader({ k, label, sort }: { k: SortKey; label: string; sort?: SortState }) {
  if (!sort) return <>{label}</>;
  const active = sort.key === k;
  const Icon = !active ? ArrowUpDown : sort.order === "asc" ? ArrowUp : ArrowDown;
  return (
    <Link href={sort.hrefs[k]} className={clsx("inline-flex items-center gap-1 hover:text-ink", active && "text-ink")} aria-label={`Sort by ${label}`}>
      {label} <Icon size={11} className={active ? "" : "opacity-50"} />
    </Link>
  );
}

export function ShipmentsTable({
  items,
  flagged = {},
  sort,
  peekBase,
  peekId,
}: {
  items: Shipment[];
  flagged?: Record<string, string>;
  sort?: SortState;
  /** The list's own address: a shipment number opens beside it as `?peek=<id>`. */
  peekBase?: string;
  peekId?: string;
}) {
  const peekHref = (id: string) => (peekBase ? `${peekBase}${peekBase.includes("?") ? "&" : "?"}peek=${id}` : `/shipments/${id}`);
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
    const url = URL.createObjectURL(new Blob([shipmentsCsv(rows)], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: csvFilename() });
    a.click();
    URL.revokeObjectURL(url);
    toast(`Exported ${rows.length} shipment${rows.length === 1 ? "" : "s"}`);
  };

  const th = "h-10 px-2 text-left text-[12px] font-medium text-muted";
  const td = "h-15 border-b border-line px-2 py-2.5 align-middle";

  return (
    <div className="relative">
      <div className="overflow-x-auto rounded-t-2xl">
        <table className="w-full min-w-[1080px] border-collapse text-[13px]">
          <thead className="bg-panel">
            <tr>
              <th className={clsx(th, "w-11 pl-4")}>
                <Checkbox
                  checked={all}
                  label="Select all"
                  onChange={() => setSelected(all ? new Set() : new Set(items.map((s) => s.id)))}
                />
              </th>
              <th className={clsx(th, "w-[150px]")}>
                <SortHeader k="number" label="Shipment" sort={sort} />
              </th>
              <th className={th}>Customer</th>
              <th className={clsx(th, "w-[22%]")}>Route</th>
              <th className={clsx(th, "w-[180px]")}>Driver</th>
              <th className={clsx(th, "w-[190px]")}>
                <SortHeader k="status" label="Status" sort={sort} />
              </th>
              <th className={clsx(th, "w-[150px]")}>
                <SortHeader k="eta" label="ETA" sort={sort} />
              </th>
              <th className={clsx(th, "w-[96px]")}>
                <SortHeader k="risk" label="Risk" sort={sort} />
              </th>
              <th className={clsx(th, "w-12 pr-4")}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((s) => {
              const isSel = selected.has(s.id);
              const late = s.delay_minutes > 0 || s.status === "failed";
              const risky = s.risk_level !== "low" && s.status !== "delivered";
              const agent = flagged[s.number];
              const onRoad = ["picked_up", "in_transit", "out_for_delivery"].includes(s.status);
              return (
                <tr
                  key={s.id}
                  aria-current={peekId === s.id ? "true" : undefined}
                  className={clsx("transition-colors last:[&>td]:border-b-0", isSel || peekId === s.id ? "bg-brand-50" : "hover:bg-panel")}
                >
                  <td className={clsx(td, "pl-4")}>
                    <Checkbox checked={isSel} label={`Select ${s.number}`} onChange={() => toggle(s.id)} />
                  </td>
                  <td className={td}>
                    <Link href={peekHref(s.id)} scroll={false} className="font-medium hover:text-brand hover:underline" title="Open beside the list">
                      {s.number}
                    </Link>
                    <p className="num truncate text-[12px] text-muted">
                      {s.pallets} pallets · {fmtInt(s.weight_lb)} lb
                    </p>
                  </td>
                  <td className={td}>
                    <Link href={`/customers/${s.customer_id}`} className="group/c flex min-w-0 items-center gap-2.5">
                      <CompanyMark name={s.customer_name} size={26} />
                      <span className="truncate group-hover/c:text-brand group-hover/c:underline">{s.customer_name}</span>
                    </Link>
                  </td>
                  <td className={td}>
                    <p className="flex items-center gap-1.5 truncate font-medium">
                      {s.origin_city}, {s.origin_region} <ArrowRight size={13} className="shrink-0 text-ink-2" /> {s.destination_city}, {s.destination_region}
                    </p>
                    <p className="truncate text-[12px] text-muted">
                      {[s.route_label, s.distance_mi ? `${s.distance_mi} mi` : ""].filter(Boolean).join(" · ") || "Route not set"}
                    </p>
                  </td>
                  <td className={td}>
                    {s.driver_name ? (
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Avatar name={s.driver_name} size={28} src={shipmentDriverPhoto(s)} />
                        <div className="min-w-0 leading-tight">
                          {s.driver_id ? (
                            <Link href={`/drivers/${s.driver_id}`} className="block truncate hover:text-brand hover:underline">
                              {s.driver_name}
                            </Link>
                          ) : (
                            <p className="truncate">{s.driver_name}</p>
                          )}
                          {s.vehicle_id ? (
                            <Link href={`/vehicles/${s.vehicle_id}`} className="block truncate text-[12px] text-muted hover:text-brand hover:underline">
                              {s.vehicle_label}
                            </Link>
                          ) : (
                            <p className="truncate text-[12px] text-muted">{s.vehicle_label}</p>
                          )}
                        </div>
                      </div>
                    ) : (
                      <span className="text-[12px] text-muted">Unassigned</span>
                    )}
                  </td>
                  <td className={td}>
                    <span className="flex items-center gap-1.5">
                      <StatusPill {...s} />
                      {agent && (
                        <span title={`Open suggestion from the ${agent}`} aria-label={`Open suggestion from the ${agent}`}>
                          <AgentOrb size={18} />
                        </span>
                      )}
                    </span>
                  </td>
                  <td className={td}>
                    <p className={clsx("num", late ? "text-bad" : risky ? "text-warn" : "")}>{fmtTime(s.eta, tz)}</p>
                    <p className="num truncate text-[12px] text-muted">
                      {s.status === "delivered" ? "Delivered" : `Window ${fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}`}
                    </p>
                  </td>
                  <td className={td}>
                    <RiskMeter level={s.risk_level} />
                  </td>
                  <td className={clsx(td, "pr-4 text-right")}>
                    <RowMenu
                      label={`Actions for ${s.number}`}
                      items={[
                        { label: "Open shipment", href: `/shipments/${s.id}` },
                        ...(onRoad ? [{ label: "Track on map", href: `/tracking?selected=${s.id}` }] : []),
                        { label: "View customer", href: `/customers/${s.customer_id}` },
                        ...(s.driver_id ? [{ label: "View driver", href: `/drivers/${s.driver_id}` }] : []),
                        { label: "Copy shipment number", copy: s.number },
                      ]}
                    />
                  </td>
                </tr>
              );
            })}
            {items.length === 0 && (
              <tr>
                <td colSpan={9} className="py-16 text-center text-muted">
                  No shipments match these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {selected.size > 0 && (
        <div className="sticky bottom-6 z-20 mx-auto mt-4 flex w-fit items-center gap-1.5 rounded-2xl bg-ink p-2 text-[13px] text-white shadow-pop">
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
