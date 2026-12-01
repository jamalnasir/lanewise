/** Overview page: where each kind of open agent suggestion is handled, and how it reads. */
export const SUGGESTION_KINDS: Record<string, { label: (n: number) => string; href: string }> = {
  assign_driver: { label: (n) => `Assign a driver to ${n} load${n === 1 ? "" : "s"}`, href: "/dispatch" },
  email_customer: { label: (n) => `Send ${n} customer update${n === 1 ? "" : "s"}`, href: "/inbox?tab=ai" },
  vehicle_in_shop: { label: (n) => `Book ${n} truck${n === 1 ? "" : "s"} into the shop`, href: "/vehicles" },
  driver_document: { label: (n) => `Chase ${n} driver document${n === 1 ? "" : "s"}`, href: "/drivers" },
  briefing: { label: () => "Read the shift briefing", href: "/agents" },
  daily_report: { label: () => "Read yesterday's on-time report", href: "/agents/briefing" },
  resequence_route: { label: (n) => `Re-order ${n} route${n === 1 ? "" : "s"}`, href: "/agents/route" },
  rebook_delivery: { label: (n) => `Rebook ${n} failed deliver${n === 1 ? "y" : "ies"}`, href: "/agents/exception" },
  escalate_exception: { label: (n) => `Check ${n} critical exception${n === 1 ? "" : "s"}`, href: "/exceptions" },
};

export const suggestionKind = (kind: string) =>
  SUGGESTION_KINDS[kind] ?? { label: (n: number) => `${n} ${kind.replaceAll("_", " ")}`, href: "/agents" };

/** "+3" / "−2" / "±0" for a comparison chip. */
export const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "±0");
