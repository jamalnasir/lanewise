"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type ShippingRuleIn, type ShippingRulePreview } from "@/lib/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<R<T>> {
  try {
    const data = await fn();
    revalidatePath("/settings/shipping-rules");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function saveShippingRuleAction(id: string | null, body: ShippingRuleIn) {
  return run(() => (id ? api.updateShippingRule(id, body) : api.createShippingRule(body)));
}

export async function toggleShippingRuleAction(id: string, enabled: boolean) {
  return run(() => api.updateShippingRule(id, { enabled }));
}

export async function deleteShippingRuleAction(id: string) {
  return run(() => api.deleteShippingRule(id));
}

export async function reorderShippingRulesAction(ids: string[]) {
  return run(() => api.reorderShippingRules(ids));
}

/** Which rule a shipment (found by its number, e.g. SL-49147) matches, condition by condition. */
export async function previewShippingRulesAction(number: string): Promise<R<ShippingRulePreview>> {
  const q = number.trim();
  if (!q) return { ok: false, error: "Enter a shipment number" };
  try {
    const found = await api.shipments({ q, limit: 5 });
    const s = found.items.find((x) => x.number.toLowerCase() === q.toLowerCase()) ?? found.items[0];
    if (!s) return { ok: false, error: `No shipment matches “${q}”` };
    return { ok: true, data: await api.previewShippingRules(s.id) };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}
