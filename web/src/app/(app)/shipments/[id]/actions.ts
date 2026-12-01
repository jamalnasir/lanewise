"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type CustomsIn, type Rates, type ShipmentCustoms } from "@/lib/api";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

async function attempt<T>(id: string, fn: () => Promise<T>): Promise<Result<{ data: T }>> {
  try {
    const data = await fn();
    revalidatePath(`/shipments/${id}`);
    revalidatePath("/shipments");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e; // includes Next.js redirects (session ended)
  }
}

export async function getRatesAction(id: string): Promise<Result<{ rates: Rates }>> {
  try {
    return { ok: true, rates: await api.shipmentRates(id) };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function buyLabelAction(
  id: string,
  quote: { carrier_account_id: string | null; carrier: string; service_code: string },
  idempotencyKey: string,
): Promise<Result> {
  const r = await attempt(id, () => api.buyLabel(id, quote, idempotencyKey));
  return r.ok ? { ok: true } : r;
}

export async function voidLabelAction(id: string): Promise<Result> {
  const r = await attempt(id, () => api.voidLabel(id));
  return r.ok ? { ok: true } : r;
}

export async function refreshTrackingAction(id: string): Promise<Result> {
  const r = await attempt(id, () => api.refreshTracking(id));
  return r.ok ? { ok: true } : r;
}

export async function saveCustomsAction(id: string, body: CustomsIn): Promise<Result<{ customs: ShipmentCustoms }>> {
  const r = await attempt(id, () => api.saveCustoms(id, body));
  return r.ok ? { ok: true, customs: r.data } : r;
}
