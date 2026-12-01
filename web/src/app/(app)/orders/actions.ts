"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type CreateShipmentFromOrder } from "@/lib/api";

export async function shipOrderAction(
  id: string,
  body: CreateShipmentFromOrder,
): Promise<{ ok: true; shipmentId: string } | { ok: false; error: string }> {
  try {
    const r = await api.shipOrder(id, body);
    revalidatePath("/orders");
    return { ok: true, shipmentId: r.shipment_id };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function retryFulfillmentAction(id: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const order = await api.retryOrderFulfillment(id);
    revalidatePath("/orders");
    return order.fulfillment_status === "sent" ? { ok: true } : { ok: false, error: order.fulfillment_error };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}
