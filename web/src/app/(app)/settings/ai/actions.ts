"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type AIPolicyIn, type AISettingsIn, type AITest } from "@/lib/api";

export async function saveAiSettingsAction(body: AISettingsIn): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await api.saveAiSettings(body);
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function testAiSettingsAction(body: {
  provider: string;
  model: string;
  base_url: string;
  api_key?: string;
}): Promise<AITest> {
  try {
    return await api.testAiSettings(body as Parameters<typeof api.testAiSettings>[0]);
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, message: e.message, latency_ms: 0 };
    throw e;
  }
}

export async function saveAiPolicyAction(body: AIPolicyIn): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await api.saveAiPolicy(body);
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { ok: true };
}
