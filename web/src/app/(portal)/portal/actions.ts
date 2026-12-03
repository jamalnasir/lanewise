"use server";

import { cookies } from "next/headers";
import QRCode from "qrcode";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import type { FormState } from "@/components/forms";
import { ApiError } from "@/lib/api";
import {
  PORTAL_COOKIE,
  portalApi,
  portalToken,
  type PortalAlertsIn,
  type PortalBookingIn,
  type PortalReturnIn,
  type PortalSession,
} from "@/lib/portal";

const str = (form: FormData, key: string) => String(form.get(key) ?? "").trim();

async function keep(s: PortalSession) {
  (await cookies()).set(PORTAL_COOKIE, s.access_token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/portal",
    maxAge: s.expires_in,
  });
}

function failure(e: unknown, values?: Record<string, string>): FormState {
  if (e instanceof ApiError) {
    const msg = e.status === 429 ? "Too many attempts. Wait a few minutes and try again." : e.message;
    return { error: msg, values };
  }
  throw e;
}

export async function portalLoginAction(_: FormState, form: FormData): Promise<FormState> {
  const slug = str(form, "slug");
  const email = str(form, "email");
  let s: PortalSession;
  try {
    const r = await portalApi.login(slug, email, String(form.get("password") ?? ""));
    // Password accepted; two-step verification is on, so a code is next (same page).
    if ("mfa_required" in r) return { values: { email, mfa_token: r.mfa_token } };
    s = r;
  } catch (e) {
    return failure(e, { email });
  }
  await keep(s);
  redirect(`/portal/${s.slug}`);
}

/** Second step of signing in: an authenticator or recovery code. */
export async function portalVerifyAction(_: FormState, form: FormData): Promise<FormState> {
  const email = str(form, "email");
  const mfaToken = str(form, "mfa_token");
  let s: PortalSession;
  try {
    s = await portalApi.verify(str(form, "slug"), mfaToken, str(form, "code"));
  } catch (e) {
    if (e instanceof ApiError && /took too long/.test(e.message)) return { error: e.message, values: { email } }; // back to the password
    return failure(e, { email, mfa_token: mfaToken });
  }
  await keep(s);
  redirect(`/portal/${s.slug}`);
}

/** Local demo: one-click sign-in to a seeded portal account (the API refuses it elsewhere). */
export async function portalDemoLoginAction(_: FormState, form: FormData): Promise<FormState> {
  let s: PortalSession;
  const email = str(form, "email");
  try {
    const r = await portalApi.demoLogin(str(form, "slug"), email);
    if ("mfa_required" in r) return { values: { email, mfa_token: r.mfa_token } };
    s = r;
  } catch (e) {
    return failure(e);
  }
  await keep(s);
  redirect(`/portal/${s.slug}`);
}

export async function portalForgotAction(_: FormState, form: FormData): Promise<FormState> {
  const email = str(form, "email");
  try {
    await portalApi.forgot(str(form, "slug"), email);
  } catch (e) {
    return failure(e, { email });
  }
  return { ok: true, values: { email } };
}

export async function portalSetPasswordAction(_: FormState, form: FormData): Promise<FormState> {
  const password = String(form.get("password") ?? "");
  if (password !== String(form.get("confirm") ?? "")) return { error: "The two passwords don't match", values: { name: str(form, "name") } };
  let s: PortalSession;
  try {
    s = await portalApi.setPassword(str(form, "token"), password, str(form, "name"), str(form, "code"));
  } catch (e) {
    return failure(e, { name: str(form, "name") });
  }
  await keep(s);
  redirect(`/portal/${s.slug}`);
}

export async function portalLogoutAction(form: FormData) {
  const token = await portalToken();
  if (token) await portalApi.logout(token).catch(() => undefined);
  (await cookies()).delete({ name: PORTAL_COOKIE, path: "/portal" });
  redirect(`/portal/${str(form, "slug")}/login?signed_out=1`);
}

type Done = { ok: true; number: string } | { ok: false; error: string };

async function attempt(fn: () => Promise<{ number: string }>, slug: string): Promise<Done> {
  try {
    const r = await fn();
    revalidatePath(`/portal/${slug}`, "layout");
    return { ok: true, number: r.number };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e; // includes the redirect to sign in again
  }
}

export async function portalReturnAction(slug: string, shipmentId: string, body: PortalReturnIn) {
  return attempt(() => portalApi.requestReturn(slug, shipmentId, body), slug);
}

export async function portalBookingAction(slug: string, body: PortalBookingIn) {
  return attempt(() => portalApi.requestBooking(slug, body), slug);
}

export async function portalCancelBookingAction(slug: string, id: string) {
  return attempt(() => portalApi.cancelBooking(slug, id), slug);
}

export async function portalAlertsAction(slug: string, body: PortalAlertsIn): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await portalApi.setAlerts(slug, body);
    revalidatePath(`/portal/${slug}/alerts`);
    return { ok: true };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

// ---------------------------------------------------------------- two-step verification

type TwoStep<T> = ({ ok: true } & T) | { ok: false; error: string };

async function twoStep<T>(slug: string, fn: () => Promise<T>, refresh = false): Promise<TwoStep<{ data: T }>> {
  try {
    const data = await fn();
    if (refresh) revalidatePath(`/portal/${slug}/security`);
    return { ok: true, data };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.status === 429 ? "Too many attempts. Wait a few minutes and try again." : e.message };
    throw e;
  }
}

/** The QR code is drawn here, on our server: the secret never goes to an outside QR service. */
export async function portalTwoStepSetupAction(slug: string): Promise<TwoStep<{ svg: string; secret: string }>> {
  const r = await twoStep(slug, () => portalApi.twoStepSetup(slug));
  if (!r.ok) return r;
  const svg = await QRCode.toString(r.data.otpauth_uri, {
    type: "svg",
    margin: 0,
    errorCorrectionLevel: "M",
    color: { dark: "#0e0e12", light: "#ffffff" },
  });
  return { ok: true, svg, secret: r.data.secret };
}

export async function portalTwoStepEnableAction(slug: string, code: string): Promise<TwoStep<{ codes: string[] }>> {
  const r = await twoStep(slug, () => portalApi.twoStepEnable(slug, code));
  return r.ok ? { ok: true, codes: r.data.recovery_codes } : r;
}

export async function portalTwoStepCodesAction(slug: string, code: string): Promise<TwoStep<{ codes: string[] }>> {
  const r = await twoStep(slug, () => portalApi.twoStepCodes(slug, code));
  return r.ok ? { ok: true, codes: r.data.recovery_codes } : r;
}

export async function portalTwoStepDisableAction(slug: string, password: string, code: string): Promise<TwoStep<object>> {
  const r = await twoStep(slug, () => portalApi.twoStepDisable(slug, password, code), true);
  return r.ok ? { ok: true } : r;
}

// ---------------------------------------------------------------- signed-in devices

export async function portalSignOutDeviceAction(slug: string, id: string, current: boolean): Promise<TwoStep<object>> {
  const r = await twoStep(slug, () => portalApi.signOutDevice(slug, id), true);
  if (r.ok && current) {
    // This browser's own session: forget its cookie and go to the sign-in page.
    (await cookies()).delete({ name: PORTAL_COOKIE, path: "/portal" });
    redirect(`/portal/${slug}/login?signed_out=1`);
  }
  return r.ok ? { ok: true } : r;
}

export async function portalSignOutOthersAction(slug: string): Promise<TwoStep<{ revoked: number }>> {
  const r = await twoStep(slug, () => portalApi.signOutOthers(slug), true);
  return r.ok ? { ok: true, revoked: r.data.revoked } : r;
}
