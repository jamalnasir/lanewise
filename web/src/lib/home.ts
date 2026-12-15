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
  low_stock: { label: (n) => `Restock ${n} product${n === 1 ? "" : "s"}`, href: "/warehouse?low=1" },
  start_cycle_count: { label: (n) => `Start ${n} cycle count${n === 1 ? "" : "s"}`, href: "/agents/stock" },
  stale_pick: { label: (n) => `Finish ${n} pick list${n === 1 ? "" : "s"}`, href: "/warehouse?tab=picks" },
  review_return: { label: (n) => `Decide on ${n} return${n === 1 ? "" : "s"}`, href: "/returns" },
  return_not_received: { label: (n) => `Chase ${n} return${n === 1 ? "" : "s"} not back`, href: "/returns?status=label_created" },
  unshipped_orders: { label: (n) => `Ship late orders from ${n} store${n === 1 ? "" : "s"}`, href: "/orders" },
  retry_fulfillment: { label: (n) => `Resend tracking for ${n} order${n === 1 ? "" : "s"}`, href: "/agents/orders" },
  store_sync_error: { label: (n) => `Fix ${n} store connection${n === 1 ? "" : "s"}`, href: "/settings/integrations" },
  temperature_excursion: { label: (n) => `Check ${n} load${n === 1 ? "" : "s"} out of temperature range`, href: "/agents/coldchain" },
  cold_chain_email: { label: (n) => `Send ${n} temperature update${n === 1 ? "" : "s"}`, href: "/inbox?tab=ai" },
  sensor_issue: { label: (n) => `Check ${n} sensor${n === 1 ? "" : "s"}`, href: "/agents/coldchain" },
  reply_message: { label: (n) => `Answer ${n} customer email${n === 1 ? "" : "s"}`, href: "/inbox?tab=ai" },
  contract_renewal: { label: (n) => `Prepare ${n} contract renewal${n === 1 ? "" : "s"}`, href: "/agents/account" },
  account_at_risk: { label: (n) => `Check in with ${n} customer${n === 1 ? "" : "s"}`, href: "/agents/account" },
  low_credit: { label: () => "Add Lanewise credit", href: "/settings/billing" },
  customs_missing: { label: (n) => `Complete customs for ${n} load${n === 1 ? "" : "s"}`, href: "/agents/customs" },
};

export const suggestionKind = (kind: string) =>
  SUGGESTION_KINDS[kind] ?? { label: (n: number) => `${n} ${kind.replaceAll("_", " ")}`, href: "/agents" };

/** "+3" / "−2" / "±0" for a comparison chip. */
export const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "±0");
