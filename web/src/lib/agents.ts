/** Shared by server and client components: agent names and how a suggestion was written. */

export const AGENT_LABELS: Record<string, string> = {
  dispatch: "Dispatch agent",
  customer: "Customer agent",
  fleet: "Fleet agent",
  route: "Route agent",
  exception: "Exception agent",
  briefing: "Operations analyst",
  stock: "Stock agent",
  returns: "Returns agent",
  orders: "Orders agent",
  coldchain: "Cold chain agent",
  inbox: "Inbox agent",
  account: "Account agent",
  credit: "Credit agent",
  customs: "Customs agent",
};

export const APPROVE_LABEL: Record<string, string> = {
  assign_driver: "Assign driver",
  email_customer: "Send email",
  vehicle_in_shop: "Mark in shop",
  driver_document: "Got it",
  low_fuel: "Got it",
  briefing: "Got it",
  daily_report: "Got it",
  resequence_route: "Apply new order",
  rebook_delivery: "Rebook delivery",
  escalate_exception: "Got it",
  low_stock: "Got it",
  start_cycle_count: "Start count",
  stale_pick: "Got it",
  review_return: "Approve return",
  return_not_received: "Got it",
  unshipped_orders: "Got it",
  retry_fulfillment: "Send again",
  store_sync_error: "Got it",
  temperature_excursion: "Got it",
  cold_chain_email: "Send email",
  sensor_issue: "Got it",
  reply_message: "Send reply",
  contract_renewal: "Got it",
  account_at_risk: "Got it",
  low_credit: "Got it",
  customs_missing: "Got it",
};

/** Suggestions that are an email a person can edit before it goes. */
export const EMAIL_KINDS = ["email_customer", "cold_chain_email", "reply_message"];

export const PROVIDER_LABELS: Record<string, string> = {
  anthropic: "Claude",
  openai: "OpenAI",
  gemini: "Gemini",
  openai_compatible: "Custom model",
};

export function engineLabel(engine: string, model: string) {
  if (engine === "llm") return model ? `LLM · ${model}` : "LLM";
  if (engine === "rules_fallback") return "Rules (LLM unavailable)";
  return "Rules";
}

/** Autonomy levels, lowest first. The backend (app/modules/ai/policy.py) enforces them. */
export const LEVELS = ["observe", "recommend", "draft", "approve_first", "autonomous"] as const;
export type Level = (typeof LEVELS)[number];

export const LEVEL_LABELS: Record<Level, string> = {
  observe: "Observe",
  recommend: "Recommend",
  draft: "Draft",
  approve_first: "Approve first",
  autonomous: "Autonomous",
};

export const levelRank = (level: string) => Math.max(0, LEVELS.indexOf(level as Level));

/** A capability runs on its own when it only posts information or acts by itself. */
export const runsOnItsOwn = (level: string) => level === "observe" || level === "autonomous";

export const DECISIONS = [
  { id: "automatic", label: "Automatic", tone: "brand" },
  { id: "approved", label: "Approved", tone: "ok" },
  { id: "dismissed", label: "Dismissed", tone: "neutral" },
  { id: "waiting", label: "Waiting", tone: "warn" },
  { id: "expired", label: "Expired", tone: "neutral" },
  { id: "failed", label: "Failed", tone: "bad" },
] as const;

export const DECISION_LABEL: Record<string, string> = Object.fromEntries(DECISIONS.map((d) => [d.id, d.label]));
export const DECISION_TONE: Record<string, (typeof DECISIONS)[number]["tone"]> = Object.fromEntries(DECISIONS.map((d) => [d.id, d.tone]));
