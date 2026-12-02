"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type ApiRequestFilter, type ApiRequestLog } from "@/lib/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<R<T>> {
  try {
    const data = await fn();
    revalidatePath("/settings/developers");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

/** Reads a page of the API request log (no revalidation: nothing changed). */
export async function apiRequestLogAction(filter: ApiRequestFilter): Promise<R<ApiRequestLog>> {
  try {
    return { ok: true, data: await api.apiRequestLog(filter) };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function createApiKeyAction(name: string, access: "read" | "write", mode: "live" | "test") {
  return run(() => api.createApiKey({ name, access, mode }));
}
export async function setApiKeyVersionAction(id: string, apiVersion: string) {
  return run(() => api.updateApiKey(id, { api_version: apiVersion }));
}
export async function revokeApiKeyAction(id: string) {
  return run(() => api.revokeApiKey(id));
}
export async function createWebhookAction(url: string, description: string, events: string[]) {
  return run(() => api.createWebhook({ url, description, events }));
}
export async function updateWebhookAction(id: string, body: { url?: string; description?: string; events?: string[]; active?: boolean }) {
  return run(() => api.updateWebhook(id, body));
}
export async function deleteWebhookAction(id: string) {
  return run(() => api.deleteWebhook(id));
}
export async function rotateWebhookSecretAction(id: string) {
  return run(() => api.rotateWebhookSecret(id));
}
export async function testWebhookAction(id: string) {
  return run(() => api.testWebhook(id));
}
export async function webhookDeliveriesAction(id: string) {
  return run(() => api.webhookDeliveries(id));
}
export async function retryWebhookDeliveryAction(id: string) {
  return run(() => api.retryWebhookDelivery(id));
}
