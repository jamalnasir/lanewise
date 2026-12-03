"use server";

import { cookies } from "next/headers";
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
    s = await portalApi.login(slug, email, String(form.get("password") ?? ""));
  } catch (e) {
    return failure(e, { email });
  }
  await keep(s);
  redirect(`/portal/${s.slug}`);
}

/** Local demo: one-click sign-in to a seeded portal account (the API refuses it elsewhere). */
export async function portalDemoLoginAction(_: FormState, form: FormData): Promise<FormState> {
  let s: PortalSession;
  try {
    s = await portalApi.demoLogin(str(form, "slug"), str(form, "email"));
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
    s = await portalApi.setPassword(str(form, "token"), password, str(form, "name"));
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
