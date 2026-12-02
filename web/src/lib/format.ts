/**
 * Dates and times are shown in the viewer's time zone (`tz`): on the server from the `lw_tz`
 * cookie (lib/timezone.ts), in client components from useTimeZone() (components/TimeZone.tsx).
 * Passing it explicitly keeps server-rendered and browser-rendered text identical, whatever time
 * zone the server itself runs in.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string, options: Intl.DateTimeFormatOptions) {
  const key = `${tz}|${JSON.stringify(options)}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { ...options, timeZone: tz });
    formatters.set(key, f);
  }
  return f;
}

const TIME: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
const DATE: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
const DAY: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };

export const fmtTime = (iso: string | null | undefined, tz: string) =>
  iso ? formatter(tz, TIME).format(new Date(iso)) : "—";
export const fmtDate = (iso: string | null | undefined, tz: string) =>
  iso ? formatter(tz, DATE).format(new Date(iso)) : "—";
export const fmtDay = (iso: string | null | undefined, tz: string) =>
  iso ? formatter(tz, DAY).format(new Date(iso)) : "—";
/** Any other date format, e.g. { month: "long", day: "numeric", year: "numeric" }. */
export const fmtDateWith = (value: string | Date, tz: string, options: Intl.DateTimeFormatOptions) =>
  formatter(tz, options).format(typeof value === "string" ? new Date(value) : value);

export function fmtWindow(start: string, end: string, tz: string) {
  return `${fmtTime(start, tz).replace(/ (AM|PM)$/, "")}–${fmtTime(end, tz)}`;
}

export const fmtInt = (n: number) => n.toLocaleString("en-US");

export function fmtMoney(n: number, compact = false) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: compact ? "compact" : "standard",
    maximumFractionDigits: compact ? 1 : 0,
  }).format(n);
}

/** Dollars with cents ($24.95); `cents = false` drops them for whole amounts ($50). */
export const fmtUsd = (v: string | number, cents = true) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(Number(v));

export const fmtPct = (n: number | null | undefined, digits = 1) =>
  n === null || n === undefined ? "—" : `${(n * 100).toFixed(digits)}%`;

/** Stable small hash for picking colors/icons from a name. */
export function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");

export const daysAgo = (n: number) => new Date(Date.now() - n * 86400000);

export function greeting(tz: string, d = new Date()) {
  const h = Number(formatter(tz, { hour: "numeric", hourCycle: "h23" }).format(d));
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

/** "Now", "12 min ago", "3 h ago", "Yesterday", "Nov 28". */
export function timeAgo(iso: string | null | undefined, tz: string) {
  if (!iso) return "Never";
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 90) return "Now";
  if (diff < 3600) return `${Math.round(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.round(diff / 3600)} h ago`;
  if (diff < 172800) return "Yesterday";
  return fmtDate(iso, tz);
}

/** "in 6 days" / "in 3 h" / "expired". */
export function timeUntil(iso: string) {
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  if (diff <= 0) return "expired";
  if (diff < 86400) return `in ${Math.max(1, Math.round(diff / 3600))} h`;
  return `in ${Math.round(diff / 86400)} days`;
}

/** "Status: in_transit" / "out_for_delivery" → "In transit" / "Out for delivery"; other text unchanged. */
export function readableStatus(text: string): string {
  const raw = text.replace(/^Status:\s*/i, "");
  if (!/^[a-z]+(_[a-z]+)*$/.test(raw)) return text;
  const words = raw.replaceAll("_", " ");
  return words[0]!.toUpperCase() + words.slice(1);
}
