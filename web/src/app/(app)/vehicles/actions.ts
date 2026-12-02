"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type FuelIn, type ServiceIn, type VehicleIn, type VehiclePatch } from "@/lib/api";

export type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

async function attempt<T>(fn: () => Promise<T>, paths: string[]): Promise<Result<T>> {
  try {
    const data = await fn();
    for (const p of paths) revalidatePath(p);
    return { ok: true, data };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

const vehiclePaths = (id: string) => ["/vehicles", `/vehicles/${id}`, "/vehicles/service"];

/** Create the vehicle, then (optionally) make a driver its regular driver. */
export async function createVehicleAction(body: VehicleIn, driverId: string | null) {
  return attempt(async () => {
    const v = await api.createVehicle(body);
    if (driverId) await api.setVehicleDriver(v.id, driverId);
    return { id: v.id, code: v.code };
  }, ["/vehicles", "/drivers"]);
}

/** Save the vehicle; the driver changes only when it differs from the current one. */
export async function updateVehicleAction(id: string, body: VehiclePatch, driver?: { from: string | null; to: string | null }) {
  return attempt(async () => {
    const v = await api.updateVehicle(id, body);
    if (driver && driver.from !== driver.to) await api.setVehicleDriver(id, driver.to);
    return { id: v.id, code: v.code };
  }, [...vehiclePaths(id), "/drivers"]);
}

export async function setVehicleDriverAction(id: string, driverId: string | null) {
  return attempt(() => api.setVehicleDriver(id, driverId), [...vehiclePaths(id), "/drivers"]);
}

export async function scheduleServiceAction(id: string, body: ServiceIn) {
  return attempt(() => api.scheduleService(id, body), vehiclePaths(id));
}

export async function completeServiceAction(
  id: string,
  recordId: string,
  body: {
    odometer_mi: number | null;
    cost: number | null;
    completed_on?: string | null;
  },
) {
  return attempt(() => api.completeService(id, recordId, body), vehiclePaths(id));
}

export async function cancelServiceAction(id: string, recordId: string) {
  return attempt(() => api.cancelService(id, recordId), vehiclePaths(id));
}

export async function deleteServiceAction(id: string, recordId: string) {
  return attempt(() => api.deleteService(id, recordId), vehiclePaths(id));
}

export async function addFuelAction(id: string, body: FuelIn) {
  return attempt(() => api.addFuel(id, body), vehiclePaths(id));
}

export async function deleteFuelAction(id: string, fuelId: string) {
  return attempt(() => api.deleteFuel(id, fuelId), vehiclePaths(id));
}

/** The browser sends the photo in FormData; it goes on to the API base64-encoded. Pages that
 *  picture the truck (shipments, tracking, the overview) show it from then on. */
export async function uploadVehiclePhotoAction(id: string, form: FormData) {
  const file = form.get("photo");
  if (!(file instanceof File) || file.size === 0) return { ok: false as const, error: "Choose a photo" };
  if (file.size > 8 * 1024 * 1024) return { ok: false as const, error: "The photo must be 8 MB or smaller" };
  return attempt(
    async () => api.uploadVehiclePhoto(id, { content_type: file.type, data_base64: Buffer.from(await file.arrayBuffer()).toString("base64") }),
    [...vehiclePaths(id), "/", "/shipments", "/tracking"],
  );
}

export async function deleteVehiclePhotoAction(id: string) {
  return attempt(() => api.deleteVehiclePhoto(id), [...vehiclePaths(id), "/", "/shipments", "/tracking"]);
}
