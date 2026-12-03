import "server-only";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { API_URL, ApiError } from "@/lib/api";
import type { components } from "@/lib/api-types";

/**
 * The customer portal's own session: a separate httpOnly cookie holding a portal token. The
 * API accepts that token only on /v1/portal endpoints, so a portal visitor can never reach the
 * staff app, and a staff session means nothing here.
 */
export const PORTAL_COOKIE = "lw_portal";

type S = components["schemas"];
export type PortalMe = S["PortalMeOut"];
export type PortalOverview = S["PortalOverviewOut"];
export type PortalShipment = S["PortalShipmentOut"];
export type PortalShipmentPage = S["PortalShipmentPage"];
export type PortalShipmentDetail = S["PortalShipmentDetail"];
export type PortalOrderPage = S["PortalOrderPage"];
export type PortalStock = S["PortalStockOut"];
export type PortalSession = S["PortalSessionOut"];
export type PortalLink = S["PortalLinkOut"];
export type PortalCompany = S["PortalCompanyOut"];
export type PortalUser = S["PortalUserOut"];
export type PortalReturn = S["PortalReturnOut"];
export type PortalReturnIn = S["PortalReturnIn"];
export type PortalBooking = S["PortalBookingOut"];
export type PortalBookingPage = S["PortalBookingPage"];
export type PortalBookingIn = S["BookingRequestIn"];
export type PortalAlert = S["PortalAlertOut"];
export type PortalChallenge = S["PortalChallengeOut"];
export type PortalTwoStep = S["PortalTwoStepOut"];
export type PortalTwoStepSetup = S["PortalTwoStepSetupOut"];
export type PortalRecoveryCodes = S["PortalRecoveryCodesOut"];
export type PortalDevice = S["PortalDeviceOut"];
export type PortalAlertsIn = S["PortalAlertsIn"];
/** Local demo only (not in the public contract). */
export type PortalDemoAccount = { email: string; name: string; customer_name: string };

async function forwarded(): Promise<Record<string, string>> {
  const h = await headers();
  const out: Record<string, string> = {};
  const ua = h.get("user-agent");
  const ip = h.get("x-forwarded-for") ?? h.get("x-real-ip");
  if (ua) out["User-Agent"] = ua;
  if (ip) out["X-Forwarded-For"] = ip;
  return out;
}

async function call<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const { token, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...rest,
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        ...(await forwarded()),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(rest.headers as Record<string, string>),
      },
    });
  } catch {
    throw new ApiError("The portal can't be reached right now. Try again in a minute.", 0);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const message =
      body?.error?.message ??
      (Array.isArray(body?.detail) ? body.detail.map((d: { msg: string }) => d.msg.replace(/^Value error, /, "")).join("; ") : body?.detail) ??
      res.statusText;
    throw new ApiError(message, res.status, body?.error?.code);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export async function portalToken() {
  return (await cookies()).get(PORTAL_COOKIE)?.value;
}

/** Signed-in calls: no session, or it ended, means back to this portal's sign-in page. */
async function signedIn<T>(slug: string, path: string): Promise<T> {
  const token = await portalToken();
  if (!token) redirect(`/portal/${slug}/login`);
  try {
    return await call<T>(path, { token });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect(`/portal/${slug}/login?ended=1`);
    // The company requires two-step verification and it isn't set up yet.
    if (e instanceof ApiError && e.status === 403 && e.code === "two_factor_required") redirect(`/portal/${slug}/security?required=1`);
    throw e;
  }
}

/** A signed-in change (POST). Returns the API's answer; a 401 sends them to sign in again. */
async function signedInPost<T>(slug: string, path: string, body?: unknown): Promise<T> {
  const token = await portalToken();
  if (!token) redirect(`/portal/${slug}/login`);
  try {
    return await call<T>(path, { method: "POST", token, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect(`/portal/${slug}/login?ended=1`);
    throw e;
  }
}

const qs = (params: Record<string, string | number | boolean | undefined>) =>
  new URLSearchParams(Object.entries(params).flatMap(([k, v]) => (v === undefined || v === "" ? [] : [[k, String(v)]]))).toString();

export const portalApi = {
  company: (slug: string) => call<PortalCompany>(`/v1/portal/companies/${encodeURIComponent(slug)}`),
  login: (slug: string, email: string, password: string) =>
    call<PortalSession | PortalChallenge>(`/v1/portal/companies/${encodeURIComponent(slug)}/login`, {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  demoAccounts: (slug: string) => call<PortalDemoAccount[]>(`/v1/portal/companies/${encodeURIComponent(slug)}/demo-accounts`),
  demoLogin: (slug: string, email: string) =>
    call<PortalSession | PortalChallenge>(`/v1/portal/companies/${encodeURIComponent(slug)}/demo-login`, {
      method: "POST",
      body: JSON.stringify({ email }),
    }),
  forgot: (slug: string, email: string) =>
    call<void>(`/v1/portal/companies/${encodeURIComponent(slug)}/forgot-password`, { method: "POST", body: JSON.stringify({ email }) }),
  link: (token: string) => call<PortalLink>(`/v1/portal/links/${encodeURIComponent(token)}`),
  verify: (slug: string, mfaToken: string, code: string) =>
    call<PortalSession>(`/v1/portal/companies/${encodeURIComponent(slug)}/login/verify`, {
      method: "POST",
      body: JSON.stringify({ mfa_token: mfaToken, code }),
    }),
  devices: (slug: string) => signedIn<PortalDevice[]>(slug, "/v1/portal/sessions"),
  signOutDevice: (slug: string, id: string) => signedInPost<void>(slug, `/v1/portal/sessions/${encodeURIComponent(id)}/revoke`),
  signOutOthers: (slug: string) => signedInPost<{ revoked: number }>(slug, "/v1/portal/sessions/revoke-others"),
  twoStep: (slug: string) => signedIn<PortalTwoStep>(slug, "/v1/portal/two-factor"),
  twoStepSetup: (slug: string) => signedInPost<PortalTwoStepSetup>(slug, "/v1/portal/two-factor/setup"),
  twoStepEnable: (slug: string, code: string) => signedInPost<PortalRecoveryCodes>(slug, "/v1/portal/two-factor/enable", { code }),
  twoStepDisable: (slug: string, password: string, code: string) =>
    signedInPost<PortalTwoStep>(slug, "/v1/portal/two-factor/disable", { password, code }),
  twoStepCodes: (slug: string, code: string) => signedInPost<PortalRecoveryCodes>(slug, "/v1/portal/two-factor/recovery-codes", { code }),
  setPassword: (token: string, password: string, name?: string, code?: string) =>
    call<PortalSession>(`/v1/portal/links/${encodeURIComponent(token)}`, {
      method: "POST",
      body: JSON.stringify({ password, name: name || null, code: code || null }),
    }),
  logout: (token: string) => call<void>("/v1/portal/logout", { method: "POST", token }),
  me: (slug: string) => signedIn<PortalMe>(slug, "/v1/portal/me"),
  overview: (slug: string) => signedIn<PortalOverview>(slug, "/v1/portal/overview"),
  shipments: (slug: string, p: { view?: string; q?: string; limit?: number; offset?: number }) =>
    signedIn<PortalShipmentPage>(slug, `/v1/portal/shipments?${qs(p)}`),
  shipment: (slug: string, id: string) => signedIn<PortalShipmentDetail>(slug, `/v1/portal/shipments/${encodeURIComponent(id)}`),
  orders: (slug: string, p: { status?: string; q?: string; limit?: number; offset?: number }) =>
    signedIn<PortalOrderPage>(slug, `/v1/portal/orders?${qs(p)}`),
  alerts: (slug: string) => signedIn<PortalAlert[]>(slug, "/v1/portal/alerts"),
  setAlerts: async (slug: string, body: PortalAlertsIn) => {
    const token = await portalToken();
    if (!token) redirect(`/portal/${slug}/login`);
    return call<PortalAlert[]>("/v1/portal/alerts", { method: "PUT", token, body: JSON.stringify(body) });
  },
  requestReturn: (slug: string, shipmentId: string, body: PortalReturnIn) =>
    signedInPost<PortalReturn>(slug, `/v1/portal/shipments/${encodeURIComponent(shipmentId)}/returns`, body),
  bookings: (slug: string, p: { limit?: number; offset?: number } = {}) => signedIn<PortalBookingPage>(slug, `/v1/portal/booking-requests?${qs(p)}`),
  requestBooking: (slug: string, body: PortalBookingIn) => signedInPost<PortalBooking>(slug, "/v1/portal/booking-requests", body),
  cancelBooking: (slug: string, id: string) => signedInPost<PortalBooking>(slug, `/v1/portal/booking-requests/${encodeURIComponent(id)}/cancel`),
  stock: (slug: string, p: { q?: string; low_stock?: boolean }) => signedIn<PortalStock[]>(slug, `/v1/portal/stock?${qs(p)}`),
};
