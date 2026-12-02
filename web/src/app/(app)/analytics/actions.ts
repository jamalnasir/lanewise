"use server";

import { ApiError, api, type AnalystInsight } from "@/lib/api";
import { getTimeZone } from "@/lib/timezone";

export async function askAnalystAction(question: string, days: number, shipmentId?: string | null): Promise<{ ok: true; data: AnalystInsight } | { ok: false; error: string }> {
  try {
    return { ok: true, data: await api.askAnalyst(question, days, shipmentId, await getTimeZone()) };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}
