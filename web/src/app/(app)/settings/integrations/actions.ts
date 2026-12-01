"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type ShopifyStoreIn } from "@/lib/api";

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
  return { ok: true, message };
}

export async function connectShopifyAction(body: ShopifyStoreIn) {
  return run(async () => {
    const store = await api.connectShopify(body);
    return `${store.name} connected · ${store.open_orders} open order${store.open_orders === 1 ? "" : "s"} imported`;
  });
}

export async function syncShopifyAction(id: string) {
  return run(async () => {
    const r = await api.syncShopify(id);
    return r.imported ? `${r.imported} new order${r.imported === 1 ? "" : "s"} imported` : "No new orders";
  });
}

export async function disconnectShopifyAction(id: string) {
  return run(async () => {
    await api.disconnectShopify(id);
    return "Store disconnected";
  });
}
