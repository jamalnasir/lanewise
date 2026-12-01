import type { Tone } from "@/components/ui";

/** Driver and vehicle statuses as shown in the app (client-safe). */
export const DRIVER_STATUS: Record<string, { label: string; tone: Tone }> = {
  driving: { label: "Driving", tone: "brand" },
  onboarding: { label: "Onboarding", tone: "warn" },
  assigned: { label: "Assigned", tone: "neutral" },
  available: { label: "Available", tone: "ok" },
  on_break: { label: "On break", tone: "warn" },
  off_duty: { label: "Off duty", tone: "neutral" },
};

export const VEHICLE_STATUS: Record<string, { label: string; tone: Tone }> = {
  in_service: { label: "In service", tone: "ok" },
  in_shop: { label: "In shop", tone: "warn" },
  out_of_service: { label: "Out of service", tone: "bad" },
};

export const ENDORSEMENTS: Record<string, string> = {
  hazmat: "Hazmat (H)",
  tanker: "Tanker (N)",
  doubles_triples: "Doubles · triples (T)",
  passenger: "Passenger (P)",
  school_bus: "School bus (S)",
};
export const DRIVER_TYPES: Record<string, string> = { company: "Company driver", owner_operator: "Owner operator", lease_operator: "Lease operator" };
export const HOS_RULES: Record<string, string> = { us_70_8: "US 70 hr / 8 day", us_60_7: "US 60 hr / 7 day", ca_80_8: "California 80 hr / 8 day" };
export const PREFERRED_CONTACT: Record<string, string> = { sms: "Text message", phone: "Phone call", email: "Email" };
export const CHECK_STATUS: Record<string, { label: string; tone: Tone }> = {
  done: { label: "Done", tone: "ok" },
  pending: { label: "Pending", tone: "neutral" },
  attention: { label: "Needs attention", tone: "warn" },
};
export const LICENCE_CLASSES = ["CDL-A", "CDL-B", "CDL-C", "Class C"];
export const US_STATES = "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" ");

export const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(1)}%`);

/* ---------- Vehicles ---------- */

export const VEHICLE_KINDS = ["Day cab", "Sleeper tractor", "Box truck 26'", "Box truck 24'", "Reefer 53'", "Dry van 53'", "Sprinter van", "Flatbed"];
export const FUEL_TYPES: Record<string, string> = {
  diesel: "Diesel",
  renewable_diesel: "Renewable diesel",
  cng: "CNG",
  electric: "Electric",
  gasoline: "Gasoline",
};
export const OWNERSHIP: Record<string, string> = { owned: "Owned", leased: "Leased", rented: "Rented" };
export const SERVICE_KINDS: Record<string, string> = {
  pm_a: "PM-A service",
  pm_b: "PM-B service",
  brakes: "Brake service",
  tires: "Tire service",
  dot_inspection: "Annual DOT inspection",
  repair: "Repair",
  other: "Other",
};
/** "Do at the same visit" options when booking a service. */
export const SAME_VISIT_ITEMS = ["Brake inspection", "Tire rotation", "Replace steer tires", "Oil sample"];

const DAY_MS = 86_400_000;
/** Whole days from today (UTC) to an ISO date; negative when past. */
export function daysUntil(isoDate: string, today = new Date()) {
  const t = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Math.round((Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`) - t) / DAY_MS);
}

type ServiceFields = { next_service_on: string | null; next_service_mi: number | null; odometer_mi: number };

/** "Due in 6 days", "Overdue 2 days", "In 1,200 mi"… with a tone for how urgent it is. */
export function serviceUrgency(v: ServiceFields, today = new Date()): { text: string; tone: "bad" | "warn" | "ok" | "muted" } {
  const days = v.next_service_on ? daysUntil(v.next_service_on, today) : null;
  const miles = v.next_service_mi !== null ? v.next_service_mi - v.odometer_mi : null;
  if ((days !== null && days < 0) || (miles !== null && miles <= 0)) {
    return { text: days !== null && days < 0 ? `Overdue ${-days} day${days === -1 ? "" : "s"}` : `Overdue ${(-(miles ?? 0)).toLocaleString("en-US")} mi`, tone: "bad" };
  }
  const parts = [days !== null ? (days === 0 ? "Due today" : `Due in ${days} day${days === 1 ? "" : "s"}`) : null, miles !== null ? `${miles.toLocaleString("en-US")} mi left` : null].filter(Boolean);
  if (!parts.length) return { text: "No service set", tone: "muted" };
  const soon = (days !== null && days <= 14) || (miles !== null && miles <= 1000);
  return { text: parts.join(" · "), tone: soon ? "warn" : "ok" };
}

export const URGENCY_CLASS: Record<string, string> = { bad: "text-bad", warn: "text-warn", ok: "text-ok", muted: "text-muted" };

type ReadyFields = {
  odometer_mi: number | null;
  insurance_policy: string;
  insurance_expires_on: string | null;
  registration_expires_on: string | null;
  inspection_due_on: string | null;
};

/** "Ready for dispatch" checklist from the vehicle form (informational only). */
export function dispatchChecklist(f: ReadyFields, today = new Date()): { label: string; ok: boolean; note: string }[] {
  const ins = f.insurance_expires_on ? daysUntil(f.insurance_expires_on, today) : null;
  const reg = f.registration_expires_on ? daysUntil(f.registration_expires_on, today) : null;
  const dot = f.inspection_due_on ? daysUntil(f.inspection_due_on, today) : null;
  return [
    { label: "Odometer entered", ok: !!f.odometer_mi && f.odometer_mi > 0, note: f.odometer_mi ? `${f.odometer_mi.toLocaleString("en-US")} mi` : "Add the current reading" },
    {
      label: "Insurance on file",
      ok: !!f.insurance_policy.trim() && (ins === null || ins >= 0),
      note: !f.insurance_policy.trim() ? "Add the policy number" : ins !== null && ins < 0 ? "Policy has expired" : ins !== null ? `Expires in ${ins} days` : "Add the expiry date",
    },
    { label: "Registration not expired", ok: reg !== null && reg >= 0, note: reg === null ? "Add the expiry date" : reg < 0 ? "Expired" : `Expires in ${reg} days` },
    { label: "DOT inspection not overdue", ok: dot !== null && dot >= 0, note: dot === null ? "Add the due date" : dot < 0 ? `Overdue ${-dot} days` : `Due in ${dot} days` },
  ];
}
