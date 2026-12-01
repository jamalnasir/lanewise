"use server";

import { revalidatePath } from "next/cache";

import { api, ApiError, type ShipmentCreate } from "@/lib/api";

export type CreateResult = { ok: true; number: string; driver: string } | { ok: false; error: string };

export async function createShipmentAction(body: ShipmentCreate, idempotencyKey: string): Promise<CreateResult> {
  try {
    const shipment = await api.createShipment(body, idempotencyKey);
    revalidatePath("/shipments");
    revalidatePath("/");
    return { ok: true, number: shipment.number, driver: shipment.driver_name };
  } catch (e) {
    return { ok: false, error: e instanceof ApiError ? e.message : "Could not create the shipment." };
  }
}
