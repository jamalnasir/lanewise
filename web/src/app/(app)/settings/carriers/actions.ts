"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type CarrierAccountIn } from "@/lib/api";

type Result = { ok: true; message: string } | { ok: false; error: string };

async function run(fn: () => Promise<unknown>, message: string): Promise<Result> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
  revalidatePath("/settings/carriers");
  return { ok: true, message };
}

export async function connectCarrierAction(body: CarrierAccountIn) {
  return run(() => api.connectCarrier(body), `${body.name} connected`);
}

export async function testCarrierAction(id: string) {
  return run(() => api.testCarrier(id), "Connection works");
}

export async function disconnectCarrierAction(id: string) {
  return run(() => api.disconnectCarrier(id), "Carrier account disconnected");
}
