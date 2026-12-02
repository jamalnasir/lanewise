"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type SalesChannelIn, type TelematicsProvider } from "@/lib/api";

type Result = { ok: true; message: string } | { ok: false; error: string };

async function run(fn: () => Promise<string>): Promise<Result> {
  let message: string;
  try {
    message = await fn();
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
  revalidatePath("/settings/integrations");
  revalidatePath("/orders");
  revalidatePath("/tracking");
  revalidatePath("/drivers");
  return { ok: true, message };
}

export async function connectChannelAction(body: SalesChannelIn) {
  return run(async () => {
    const store = await api.connectChannel(body);
    return `${store.name} connected · ${store.open_orders} open order${store.open_orders === 1 ? "" : "s"} imported`;
  });
}

export async function syncChannelAction(id: string) {
  return run(async () => {
    const r = await api.syncChannel(id);
    return r.imported ? `${r.imported} new order${r.imported === 1 ? "" : "s"} imported` : "No new orders";
  });
}

export async function disconnectChannelAction(id: string) {
  return run(async () => {
    await api.disconnectChannel(id);
    return "Store disconnected";
  });
}

const PROVIDER_NAME: Record<TelematicsProvider, string> = { samsara: "Samsara", motive: "Motive" };

function matched(c: { vehicles_matched: number; vehicles_seen: number; drivers_matched: number; drivers_seen: number }) {
  return `${c.vehicles_matched} of ${c.vehicles_seen} vehicles and ${c.drivers_matched} of ${c.drivers_seen} drivers matched`;
}

export async function connectTelematicsAction(provider: TelematicsProvider, token: string, region: "us" | "eu" | "ca") {
  return run(async () => {
    const c = await api.connectTelematics(provider, { token, region });
    return `${PROVIDER_NAME[provider]} connected · ${matched(c)}`;
  });
}

export async function syncTelematicsAction(provider: TelematicsProvider) {
  return run(async () => {
    const c = await api.syncTelematics(provider);
    if (c.last_error) throw new ApiError(c.last_error, 400);
    return `${PROVIDER_NAME[provider]} synced · ${matched(c)}`;
  });
}

export async function disconnectTelematicsAction(provider: TelematicsProvider) {
  return run(async () => {
    await api.disconnectTelematics(provider);
    return `${PROVIDER_NAME[provider]} disconnected`;
  });
}
