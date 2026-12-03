"use server";

import { revalidatePath } from "next/cache";

import { ApiError, api, type ProductImportSettings, type ProductImportTarget, type ProductInT } from "@/lib/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>, paths: string[] = ["/warehouse"]): Promise<R<T>> {
  try {
    const data = await fn();
    for (const p of paths) revalidatePath(p);
    return { ok: true, data };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function createWarehouseAction(body: { location_id: string; code: string; count_every_days: number }) {
  return run(() => api.createWarehouse(body));
}
export async function updateWarehouseAction(id: string, countEveryDays: number) {
  return run(() => api.updateWarehouse(id, { count_every_days: countEveryDays }));
}
export async function addBinsAction(warehouseId: string, body: { prefix: string; start: number; end: number; zone: string }) {
  return run(() => api.addBins(warehouseId, body));
}
export async function binsAction(warehouseId: string) {
  return run(() => api.bins(warehouseId), []);
}
export async function createProductAction(body: ProductInT) {
  return run(() => api.createProduct(body));
}
export async function customerProductsAction(customerId: string) {
  return run(() => api.products({ customer_id: customerId, limit: 200 }), []);
}
export async function setKitAction(id: string, components: { product_id: string; quantity: number }[]) {
  return run(() => api.setKitComponents(id, components));
}
export async function lookupProductsAction(q: string, customerId?: string) {
  return run(() => api.products({ q, customer_id: customerId, limit: 20 }), []);
}
export async function receiveAction(body: { reference: string; lines: { product_id: string; bin_id: string; quantity: number }[] }) {
  return run(() => api.receiveStock(body));
}
export async function adjustAction(body: { product_id: string; bin_id: string; quantity: number; reason: string }) {
  return run(() => api.adjustStock(body));
}
export async function transferAction(body: { product_id: string; from_bin_id: string; to_bin_id: string; quantity: number }) {
  return run(() => api.transferStock(body));
}
export async function createPickListAction(orderId: string, warehouseId: string) {
  return run(() => api.createPickList({ order_id: orderId, warehouse_id: warehouseId }), ["/warehouse", "/orders"]);
}
export async function scanPickAction(id: string, code: string) {
  return run(() => api.scanPick(id, code), []);
}
export async function setPickedAction(id: string, lineId: string, picked: number) {
  return run(() => api.setPicked(id, lineId, picked), []);
}
export async function completePickAction(id: string) {
  return run(() => api.completePick(id));
}
export async function packPickAction(id: string, body: { weight_lb: number; length_in?: number; width_in?: number; height_in?: number }) {
  return run(() => api.packPick(id, body), ["/warehouse", "/orders", "/shipments"]);
}
export async function cancelPickAction(id: string) {
  return run(() => api.cancelPick(id), ["/warehouse", "/orders"]);
}
export async function startCountAction(warehouseId: string) {
  return run(() => api.startCount({ warehouse_id: warehouseId }));
}
export async function recordCountAction(id: string, body: { bin_id: string; product_id?: string; code?: string; counted: number; reason?: string }) {
  return run(() => api.recordCount(id, body), []);
}
export async function completeCountAction(id: string) {
  return run(() => api.completeCount(id));
}
export async function cancelCountAction(id: string) {
  return run(() => api.cancelCount(id));
}
export async function setStockSyncAction(channelId: string, on: boolean) {
  return run(() => api.setStockSync(channelId, on), ["/settings/integrations"]);
}
export async function syncStockNowAction(channelId: string) {
  return run(() => api.syncStockNow(channelId), ["/settings/integrations"]);
}

export async function previewProductImportAction(
  filename: string,
  data: string,
  settings: ProductImportSettings,
  mapping?: Record<string, ProductImportTarget>,
) {
  return run(() => api.previewProductImport({ filename, data_base64: data, mapping, ...settings }), []);
}
export async function productImportsAction() {
  return run(() => api.productImports());
}

export async function undoProductImportAction(id: string) {
  return run(() => api.undoProductImport(id));
}

export async function importProductsAction(filename: string, data: string, settings: ProductImportSettings, mapping: Record<string, ProductImportTarget>) {
  return run(() => api.importProducts({ filename, data_base64: data, mapping, ...settings }));
}
