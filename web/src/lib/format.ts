const timeFmt = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const dateFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const weekdayFmt = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" });

export const fmtTime = (iso?: string | null) => (iso ? timeFmt.format(new Date(iso)) : "—");
export const fmtDate = (iso?: string | null) => (iso ? dateFmt.format(new Date(iso)) : "—");
export const fmtDay = (iso?: string | null) => (iso ? weekdayFmt.format(new Date(iso)) : "—");

export function fmtWindow(start: string, end: string) {
  return `${fmtTime(start).replace(/ (AM|PM)$/, "")}–${fmtTime(end)}`;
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

export function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}
