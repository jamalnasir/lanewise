"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type AgentDryRun, type AgentSettingsIn, type Suggestion } from "@/lib/api";

type Result = { ok: true; message: string } | { ok: false; error: string };

async function run(fn: () => Promise<string>): Promise<Result> {
  let message: string;
  try {
    message = await fn();
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
  revalidatePath("/", "layout"); // suggestions show on several pages
  return { ok: true, message };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export async function runAgentsAction(agent?: string) {
  return run(async () => {
    const r = await api.runAgents(agent);
    const parts = [r.created ? plural(r.created, "new suggestion") : "No new suggestions"];
    if (r.expired) parts.push(`${r.expired} resolved on their own`);
    if (r.llm_calls) parts.push(`${plural(r.llm_calls, "LLM call")}`);
    if (r.fallbacks) parts.push(`${r.fallbacks} written by rules instead${r.errors[0] ? ` (${r.errors[0]})` : ""}`);
    if (r.auto_approved) parts.push(`${r.auto_approved} carried out automatically`);
    if (r.notes?.[0]) parts.push(r.notes[0]);
    return parts.join(" · ");
  });
}

export async function approveSuggestionAction(id: string, edits?: { subject?: string; body?: string }) {
  return run(async () => {
    const s = await api.approveSuggestion(id, edits);
    if (s.kind === "assign_driver") return "Driver assigned";
    if (s.kind === "email_customer" || s.kind === "cold_chain_email" || s.kind === "reply_message")
      return `Email sent to ${String(s.action.to ?? "the customer")}`;
    if (s.kind === "vehicle_in_shop") return `${s.ref} marked in the shop`;
    if (s.kind === "start_cycle_count") return `Cycle count started in ${s.ref}`;
    if (s.kind === "review_return") return `${s.ref} approved; buy its label on the Returns page`;
    if (s.kind === "retry_fulfillment") return `Tracking sent to the store for ${s.ref}`;
    return "Marked as done";
  });
}

/** `needsReason`: the workspace asks for a reason when dismissing; ask and try again. */
export async function dismissSuggestionAction(id: string, reason?: string): Promise<Result | { ok: false; error: string; needsReason: true }> {
  try {
    await api.dismissSuggestion(id, reason);
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.code === "dismiss_reason_required") return { ok: false, error: e.message, needsReason: true };
      return { ok: false, error: e.message };
    }
    throw e;
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Dismissed" };
}

export async function approveAllAction(ids: string[]) {
  return run(async () => {
    const r = await api.approveAll(ids);
    const parts = [`${plural(r.approved, "suggestion")} approved`];
    if (r.failed.length) parts.push(`${r.failed.length} couldn't be done: ${r.failed[0]!.error}`);
    return parts.join(" · ");
  });
}

export async function pauseAgentsAction(paused: boolean) {
  return run(async () => {
    await api.pauseAgents(paused);
    return paused ? "All agents paused" : "Agents resumed";
  });
}

/** For the notifications panel, which opens on any page. */
export async function openSuggestionsAction(): Promise<Suggestion[]> {
  try {
    return (await api.suggestions({ status: "open", limit: 30 })).items;
  } catch (e) {
    if (e instanceof ApiError) return [];
    throw e;
  }
}

export async function saveAgentAction(agent: string, body: AgentSettingsIn) {
  return run(async () => {
    await api.saveAgent(agent, body, "UTC");
    return "Agent settings saved";
  });
}

export async function testRunAgentAction(agent: string): Promise<{ ok: true; result: AgentDryRun } | { ok: false; error: string }> {
  try {
    return { ok: true, result: await api.testRunAgent(agent) };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}
