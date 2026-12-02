"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api } from "@/lib/api";

async function run<T>(fn: () => Promise<T>): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const data = await fn();
    revalidatePath("/settings/predictions");
    revalidatePath("/shipments");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function trainAction() {
  return run(() => api.trainPredictions());
}

export async function saveLateCostAction(lateCost: string | null) {
  return run(() => api.updatePredictionSettings(lateCost));
}
