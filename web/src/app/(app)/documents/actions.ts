"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type DocumentIn } from "@/lib/api";

type Result = { ok: true } | { ok: false; error: string };

async function attempt(fn: () => Promise<unknown>): Promise<Result> {
  try {
    await fn();
    revalidatePath("/documents");
    revalidatePath("/drivers", "layout");
    revalidatePath("/vehicles", "layout");
    return { ok: true };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

/** The browser sends the file in FormData; it's passed on to the API base64-encoded. */
export async function uploadDocumentAction(form: FormData): Promise<Result> {
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose a file" };
  if (file.size > 10 * 1024 * 1024) return { ok: false, error: "Files can be up to 10 MB" };
  const opt = (k: string) => String(form.get(k) ?? "").trim() || null;
  const body: DocumentIn = {
    kind: String(form.get("kind")) as DocumentIn["kind"],
    filename: file.name,
    content_type: file.type || "application/octet-stream",
    data_base64: Buffer.from(await file.arrayBuffer()).toString("base64"),
    shipment_id: opt("shipment_id"),
    driver_id: opt("driver_id"),
    vehicle_id: opt("vehicle_id"),
    expires_on: opt("expires_on"),
    notes: String(form.get("notes") ?? ""),
    fulfils_id: opt("fulfils_id"),
  };
  return attempt(() => api.uploadDocument(body));
}

export async function setDocumentStatusAction(id: string, status: "verified" | "rejected" | "needs_review") {
  return attempt(() => api.updateDocument(id, { status }));
}

export async function deleteDocumentAction(id: string) {
  return attempt(() => api.deleteDocument(id));
}

export async function requestDocumentAction(body: {
  kind: DocumentIn["kind"];
  driver_id: string;
  shipment_id: string | null;
  message: string;
  email_driver: boolean;
}): Promise<{ ok: true; emailed: boolean; note: string } | { ok: false; error: string }> {
  try {
    const r = await api.requestDocument(body);
    revalidatePath("/documents");
    revalidatePath("/inbox");
    return { ok: true, emailed: r.emailed, note: r.note };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

/** The driver's recent and current loads, for the request form. */
export async function driverShipmentsAction(driverId: string): Promise<{ id: string; label: string }[]> {
  const page = await api.shipments({ driver_id: driverId, limit: 30, sort: "pickup", order: "desc" });
  return page.items.map((s) => ({ id: s.id, label: `${s.number} · ${s.origin_city} → ${s.destination_city}` }));
}
