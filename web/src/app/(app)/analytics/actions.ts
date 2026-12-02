"use server";

import { ApiError, api, type AnalystInsight } from "@/lib/api";

export async function askAnalystAction(question: string, days: number): Promise<{ ok: true; data: AnalystInsight } | { ok: false; error: string }> {
  try {
    return { ok: true, data: await api.askAnalyst(question, days) };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}
