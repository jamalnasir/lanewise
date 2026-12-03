"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api } from "@/lib/api";

type R = { ok: true; shipmentId?: string | null } | { ok: false; error: string };

export async function bookRequestAction(id: string): Promise<R> {
  try {
    const r = await api.bookBookingRequest(id);
    revalidatePath("/shipments", "layout");
    return { ok: true, shipmentId: r.shipment_id };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function declineRequestAction(id: string, note: string): Promise<R> {
  try {
    await api.declineBookingRequest(id, note);
    revalidatePath("/shipments", "layout");
    return { ok: true };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}
