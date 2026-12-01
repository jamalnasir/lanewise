"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type ReturnRequest, type StaffReturnIn } from "@/lib/api";

type Result = { ok: true; data: ReturnRequest } | { ok: false; error: string };

async function attempt(fn: () => Promise<ReturnRequest>): Promise<Result> {
  try {
    const data = await fn();
    revalidatePath("/returns");
    revalidatePath(`/shipments/${data.shipment_id}`);
    if (data.return_shipment_id) revalidatePath(`/shipments/${data.return_shipment_id}`);
    return { ok: true, data };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function createReturnAction(shipmentId: string, body: StaffReturnIn) {
  return attempt(() => api.createReturn(shipmentId, body));
}

export async function approveReturnAction(id: string) {
  return attempt(() => api.approveReturn(id));
}

export async function rejectReturnAction(id: string, note: string) {
  return attempt(() => api.rejectReturn(id, note));
}

export async function receiveReturnAction(id: string) {
  return attempt(() => api.receiveReturn(id));
}

export async function emailReturnLabelAction(id: string) {
  return attempt(() => api.emailReturnLabel(id));
}
