/** Shared by server and client components: agent names and how a suggestion was written. */

export const AGENT_LABELS: Record<string, string> = {
  dispatch: "Dispatch agent",
  customer: "Customer agent",
  fleet: "Fleet agent",
  briefing: "Ops briefing",
};

export const APPROVE_LABEL: Record<string, string> = {
  assign_driver: "Assign driver",
  email_customer: "Send email",
  vehicle_in_shop: "Mark in shop",
  driver_document: "Got it",
  briefing: "Got it",
};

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
