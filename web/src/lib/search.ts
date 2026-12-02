import type { Tone } from "@/components/ui";

/** Command palette: result groups, filter chips, quick actions and badge styling. */

export type SearchKind = "shipment" | "customer" | "driver" | "vehicle" | "route_plan" | "exception" | "document" | "conversation";

/** Group order and labels (the API returns groups in the same order). */
export const SEARCH_GROUPS: { kind: SearchKind; label: string; chip: string; listHref?: (q: string) => string }[] = [
  { kind: "shipment", label: "Shipments", chip: "Shipments", listHref: (q) => `/shipments?q=${encodeURIComponent(q)}` },
  { kind: "customer", label: "Customers", chip: "Customers", listHref: (q) => `/customers?q=${encodeURIComponent(q)}` },
  { kind: "driver", label: "Drivers", chip: "Drivers", listHref: (q) => `/drivers?q=${encodeURIComponent(q)}` },
  { kind: "vehicle", label: "Vehicles", chip: "Vehicles" },
  { kind: "route_plan", label: "Route plans", chip: "Routes" },
  { kind: "exception", label: "Exceptions", chip: "Exceptions", listHref: () => "/exceptions" },
  { kind: "document", label: "Documents", chip: "Documents" },
  { kind: "conversation", label: "Conversations", chip: "Messages" },
];

export type QuickAction = { id: string; label: string; href: string; keywords: string };

export const QUICK_ACTIONS: QuickAction[] = [
  { id: "new-shipment", label: "New shipment", href: "/shipments/new", keywords: "create book load" },
  { id: "add-driver", label: "Add driver", href: "/drivers/new", keywords: "new create hire" },
  { id: "add-vehicle", label: "Add vehicle", href: "/vehicles/new", keywords: "new create truck fleet" },
  { id: "new-customer", label: "New customer", href: "/customers/new", keywords: "add create account" },
  { id: "new-message", label: "New message", href: "/inbox?compose=1", keywords: "compose email sms inbox communication" },
  { id: "dispatch", label: "Dispatch", href: "/dispatch", keywords: "assign board timeline" },
  { id: "exceptions", label: "Exceptions", href: "/exceptions", keywords: "late delayed risk alerts" },
  { id: "agents", label: "AI agents", href: "/agents", keywords: "suggestions automation" },
  { id: "settings", label: "Settings", href: "/settings", keywords: "workspace team preferences" },
];

export function matchQuickActions(q: string): QuickAction[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return QUICK_ACTIONS;
  return QUICK_ACTIONS.filter((a) => {
    const text = `${a.label} ${a.keywords}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

const BADGE_TONE: Record<string, Tone> = {
  delivered: "ok",
  verified: "ok",
  active: "ok",
  completed: "ok",
  in_service: "ok",
  on_duty: "ok",
  booked: "neutral",
  assigned: "brand",
  picked_up: "brand",
  in_transit: "brand",
  out_for_delivery: "brand",
  scheduled: "brand",
  dispatched: "brand",
  growing: "brand",
  unread: "brand",
  needs_review: "warn",
  onboarding: "warn",
  in_shop: "warn",
  on_break: "warn",
  at_risk: "warn",
  delayed: "bad",
  critical: "bad",
  high: "bad",
  medium: "warn",
  low: "neutral",
  driving: "brand",
  failed: "bad",
  cancelled: "bad",
  rejected: "bad",
  churned: "bad",
  out_of_service: "bad",
};

export const badgeTone = (badge: string): Tone => BADGE_TONE[badge] ?? "neutral";
export const badgeLabel = (badge: string) => {
  const s = badge.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** Items opened from the palette, newest first (per browser). */
export type RecentItem = { kind: SearchKind | "action"; id: string; title: string; subtitle: string; href: string };

const RECENT_KEY = "lanewise.palette.recent";
const RECENT_MAX = 5;

export function readRecent(): RecentItem[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(raw) ? (raw as RecentItem[]).filter((r) => r && typeof r.href === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function rememberRecent(item: RecentItem): void {
  try {
    const rest = readRecent().filter((r) => r.href !== item.href);
    localStorage.setItem(RECENT_KEY, JSON.stringify([item, ...rest].slice(0, RECENT_MAX)));
  } catch {
    // storage blocked: recents are a convenience
  }
}

/** SearchBox (and anything else) opens the palette by dispatching this event. */
export const OPEN_PALETTE_EVENT = "lanewise:open-command-palette";
