"use server";

import { ApiError, api, type PublicReturnIn, type ReturnLookup } from "@/lib/api";

export async function lookupAction(
  tracking_number: string,
  postal_code: string,
): Promise<{ ok: true; data: ReturnLookup } | { ok: false; error: string }> {
  try {
    return { ok: true, data: await api.lookupReturn({ tracking_number, postal_code }) };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.status === 429 ? "Too many tries. Wait a while and try again." : e.message };
    throw e;
  }
}

export async function requestAction(
  body: PublicReturnIn,
): Promise<{ ok: true; number: string } | { ok: false; error: string }> {
  try {
    return { ok: true, number: (await api.requestReturn(body)).number };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.status === 429 ? "Too many tries. Wait a while and try again." : e.message };
    throw e;
  }
}
