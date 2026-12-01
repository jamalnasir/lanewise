"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type RoutePlan, type RoutePlanIn, type RouteStopIn } from "@/lib/api";

export type PlanResult = { ok: true; plan: RoutePlan } | { ok: false; error: string };

async function attempt(fn: () => Promise<RoutePlan>): Promise<PlanResult> {
  try {
    const plan = await fn();
    revalidatePath("/routes");
    return { ok: true, plan };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function optimizeAction(id: string) {
  return attempt(() => api.optimizeRoutePlan(id));
}
export async function applyAction(id: string) {
  return attempt(() => api.applyRoutePlan(id));
}
export async function keepCurrentAction(id: string) {
  return attempt(() => api.dismissRoutePlan(id));
}
export async function replaceStopsAction(id: string, stops: RouteStopIn[]) {
  return attempt(() => api.replaceRouteStops(id, stops));
}
export async function updatePlanAction(id: string, body: { driver_id?: string | null; vehicle_id?: string | null; depart_time?: string; status?: RoutePlan["status"]; name?: string }) {
  return attempt(() => api.updateRoutePlan(id, body));
}
export async function createPlanAction(body: RoutePlanIn) {
  return attempt(() => api.createRoutePlan(body));
}
