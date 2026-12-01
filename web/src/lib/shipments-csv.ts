import type { components } from "./api-types";

type Shipment = components["schemas"]["ShipmentOut"];

const COLUMNS: [string, (s: Shipment) => string | number | null][] = [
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

function cell(v: string | number | null) {
  const text = v === null ? "" : String(v);
  // Quote anything with a comma, quote or line break; a leading = + - @ is prefixed so
  // spreadsheet apps don't run it as a formula.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Shipments as CSV (with a byte-order mark so Excel reads UTF-8). */
export function shipmentsCsv(rows: Shipment[]): string {
  const lines = [COLUMNS.map(([h]) => h), ...rows.map((s) => COLUMNS.map(([, get]) => get(s)))];
  return "\ufeff" + lines.map((r) => r.map(cell).join(",")).join("\r\n");
}

export const csvFilename = (prefix = "shipments") => `${prefix}-${new Date().toISOString().slice(0, 10)}.csv`;
