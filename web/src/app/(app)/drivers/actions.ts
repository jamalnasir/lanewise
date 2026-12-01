"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type DriverIn, type DriverPatch, type VehiclePatch } from "@/lib/api";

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

export async function createDriverAction(body: DriverIn) {
  return attempt(() => api.createDriver(body), ["/drivers"]);
}
export async function updateDriverAction(id: string, body: DriverPatch) {
  return attempt(() => api.updateDriver(id, body), ["/drivers", `/drivers/${id}`]);
}
export async function setDriverCheckAction(id: string, key: string, status: "pending" | "done" | "attention", note = "") {
  return attempt(() => api.setDriverCheck(id, key, { status, note }), ["/drivers", `/drivers/${id}`]);
}
export async function removeDriverAction(id: string) {
  return attempt(() => api.removeDriver(id), ["/drivers"]);
}
export async function updateVehicleAction(id: string, body: VehiclePatch) {
  return attempt(() => api.updateVehicle(id, body), ["/vehicles", `/vehicles/${id}`]);
}
export async function removeVehicleAction(id: string) {
  return attempt(() => api.removeVehicle(id), ["/vehicles"]);
}
export async function assignShipmentAction(shipmentId: string, driverId: string | null, vehicleId?: string | null) {
  return attempt(
    () => api.assignShipment(shipmentId, { driver_id: driverId, vehicle_id: vehicleId ?? null, use_driver_vehicle: vehicleId === undefined }),
    ["/drivers", "/vehicles", "/dispatch", "/shipments", `/shipments/${shipmentId}`],
  );
}
