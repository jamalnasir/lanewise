import "server-only";

import type { components } from "./api-types";

export type Shipment = components["schemas"]["ShipmentOut"];
export type ShipmentPage = components["schemas"]["ShipmentPage"];
export type ShipmentCounts = components["schemas"]["ShipmentCounts"];
export type ShipmentStatus = Shipment["status"];
export type RiskLevel = Shipment["risk_level"];
export type Customer = components["schemas"]["CustomerOut"];
export type CustomerPage = components["schemas"]["CustomerPage"];
export type DashboardSummary = components["schemas"]["DashboardSummary"];
export type ShipmentCreate = components["schemas"]["ShipmentCreate"];

const API_URL = process.env.API_URL ?? "http://localhost:8000";
// Phase 0: demo tenant from the seed script. Phase 1: tenant from the signed-in session.
const TENANT_ID = process.env.TENANT_ID ?? "00000000-0000-4000-8000-000000000001";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        "X-Tenant-ID": TENANT_ID,
        ...init?.headers,
      },
      cache: "no-store",
    });
  } catch {
    throw new ApiError(`Cannot reach the API at ${API_URL}. Is the backend running?`, 0);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const message =
      body?.error?.message ??
      (Array.isArray(body?.detail) ? body.detail.map((d: { msg: string }) => d.msg).join("; ") : body?.detail) ??
      res.statusText;
    throw new ApiError(message, res.status);
  }
  return res.json() as Promise<T>;
}

export const api = {
  dashboard: () => request<DashboardSummary>("/v1/dashboard/summary"),
  shipments: (params: { view?: string; q?: string; customer_id?: string; limit?: number; offset?: number } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
    return request<ShipmentPage>(`/v1/shipments?${qs}`);
  },
  shipment: (id: string) => request<Shipment>(`/v1/shipments/${id}`),
  createShipment: (body: ShipmentCreate, idempotencyKey: string) =>
    request<Shipment>("/v1/shipments", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Idempotency-Key": idempotencyKey },
    }),
  customers: (limit = 50, offset = 0) => request<CustomerPage>(`/v1/customers?limit=${limit}&offset=${offset}`),
  customer: (id: string) => request<Customer>(`/v1/customers/${id}`),
};
