/** Communication (inbox): shared constants and helpers for the page and its dialogs. */

export const INBOX_TABS = [
  { id: "customers", label: "Customers", kind: "customer", count: "customers" },
  { id: "drivers", label: "Drivers", kind: "driver", count: "drivers" },
  { id: "internal", label: "Internal", kind: "internal", count: "internal" },
  { id: "ai", label: "AI drafts", kind: null, count: "ai_drafts" },
] as const;

export type InboxTab = (typeof INBOX_TABS)[number]["id"];

export const isInboxTab = (v: string | undefined): v is InboxTab => INBOX_TABS.some((t) => t.id === v);

/** Tokens a template can use; the server fills them from real shipment, contact and driver data. */
export const TEMPLATE_TOKENS = ["first name", "shipment", "eta", "window", "link", "driver"] as const;

export const TONES = [
  { id: "professional", label: "Professional" },
  { id: "concise", label: "Concise" },
  { id: "reassuring", label: "Reassuring" },
] as const;
export type Tone = (typeof TONES)[number]["id"];

export const SMS_SEGMENT = 160;
export const smsSegments = (text: string) => Math.max(1, Math.ceil(text.length / SMS_SEGMENT));

export function engineLabel(engine: string, model: string) {
  if (engine === "llm") return `Drafted by ${model || "the language model"}`;
  if (engine === "rules_fallback") return "Drafted by rules (the language model wasn't available)";
  return "Drafted by rules from the shipment's real status";
}

/** "/inbox?tab=…&c=…" keeping only the params that are set. */
export function inboxHref(params: Record<string, string | undefined | null>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
  const s = qs.toString();
  return s ? `/inbox?${s}` : "/inbox";
}

const dayKey = (d: Date, tz: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** "Today", "Yesterday" or "Tue, Dec 1" for grouping messages by day. */
export function dayLabel(iso: string, tz: string) {
  const d = new Date(iso);
  const today = new Date();
  const key = dayKey(d, tz);
  if (key === dayKey(today, tz)) return "Today";
  if (key === dayKey(new Date(today.getTime() - 86400000), tz)) return "Yesterday";
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(d);
}

/** The thread list's time: the clock time today, "Yesterday", else the date. */
export function listTime(iso: string, tz: string) {
  const label = dayLabel(iso, tz);
  if (label === "Today")
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
  return label.replace(/^\w+, /, "");
}
