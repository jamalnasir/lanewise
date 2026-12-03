"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type SensorAlertSettingsT } from "@/lib/api";

async function run<T>(fn: () => Promise<T>): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const data = await fn();
    revalidatePath("/settings/sensors");
    revalidatePath("/shipments", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function addDeviceAction(body: { name: string; serial: string; model: string }) {
  return run(() => api.createDevice(body));
}

export async function rotateDeviceKeyAction(id: string) {
  return run(() => api.rotateDeviceKey(id));
}

export async function retireDeviceAction(id: string) {
  return run(() => api.retireDevice(id));
}

export async function assignDeviceAction(id: string, shipmentId: string | null) {
  return run(() => api.assignDevice(id, shipmentId));
}

export async function saveSensorAlertsAction(body: SensorAlertSettingsT) {
  return run(() => api.setSensorAlerts(body));
}

export async function setTemperatureRangeAction(shipmentId: string, minC: string | null, maxC: string | null) {
  return run(() => api.setTemperatureRange(shipmentId, { min_c: minC, max_c: maxC }));
}
