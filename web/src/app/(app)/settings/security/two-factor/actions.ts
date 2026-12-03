"use server";

import { revalidatePath } from "next/cache";
import QRCode from "qrcode";

import { ApiError, api } from "@/lib/api";

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

/** `revalidate: false` when the page must stay as it is until the person continues (the
 *  recovery codes screen would otherwise be replaced by the refreshed "it's on" view). */
async function attempt<T>(fn: () => Promise<T>, revalidate = true): Promise<Result<{ data: T }>> {
  try {
    const data = await fn();
    if (revalidate) {
      revalidatePath("/settings/security");
      revalidatePath("/settings/team");
    }
    return { ok: true, data };
  } catch (e) {
    if (e instanceof ApiError) {
      return { ok: false, error: e.status === 429 ? "Too many attempts. Wait a few minutes and try again." : e.message };
    }
    throw e;
  }
}

/** Start enrollment. The QR code is rendered here, on our server: the secret never goes to a
 *  third-party QR service. */
export async function startSetupAction(): Promise<Result<{ svg: string; secret: string }>> {
  const r = await attempt(() => api.twoFactorSetup(), false);
  if (!r.ok) return r;
  const svg = await QRCode.toString(r.data.otpauth_uri, {
    type: "svg",
    margin: 0,
    errorCorrectionLevel: "M",
    color: { dark: "#0e0e12", light: "#ffffff" },
  });
  return { ok: true, svg, secret: r.data.secret };
}

export async function enableAction(code: string): Promise<Result<{ codes: string[] }>> {
  const r = await attempt(() => api.twoFactorEnable(code), false);
  return r.ok ? { ok: true, codes: r.data.recovery_codes } : r;
}

export async function regenerateCodesAction(code: string): Promise<Result<{ codes: string[] }>> {
  const r = await attempt(() => api.twoFactorRecoveryCodes(code), false);
  return r.ok ? { ok: true, codes: r.data.recovery_codes } : r;
}

export async function disableAction(password: string, code: string): Promise<Result<object>> {
  const r = await attempt(() => api.twoFactorDisable(password, code));
  return r.ok ? { ok: true } : r;
}

export async function setRequirePortalTwoFactorAction(required: boolean): Promise<Result<object>> {
  const r = await attempt(() => api.setRequirePortalTwoFactor(required));
  return r.ok ? { ok: true } : r;
}

export async function setRequireTwoFactorAction(required: boolean): Promise<Result<object>> {
  const r = await attempt(() => api.setRequireTwoFactor(required));
  return r.ok ? { ok: true } : r;
}
