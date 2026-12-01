"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type Suggestion } from "@/lib/api";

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
    return parts.join(" · ");
  });
}

export async function approveSuggestionAction(id: string, edits?: { subject?: string; body?: string }) {
  return run(async () => {
    const s = await api.approveSuggestion(id, edits);
    if (s.kind === "assign_driver") return "Driver assigned";
    if (s.kind === "email_customer") return `Email sent to ${String(s.action.to ?? "the customer")}`;
    if (s.kind === "vehicle_in_shop") return `${s.ref} marked in the shop`;
    return "Marked as done";
  });
}

export async function dismissSuggestionAction(id: string) {
  return run(async () => {
    await api.dismissSuggestion(id);
    return "Dismissed";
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
