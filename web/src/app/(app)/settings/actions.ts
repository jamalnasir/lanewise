"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { ApiError, api, type BillingDetails, type CompanyProfileIn, type LocationIn, type NotificationPrefsIn, type Role } from "@/lib/api";
import { clearSession } from "@/lib/session";

export type ActionResult = { ok: true; message?: string } | { ok: false; error: string };

async function run(fn: () => Promise<unknown>, path: string, message?: string): Promise<ActionResult> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e; // includes Next.js redirects (session ended)
  }
  revalidatePath(path);
  return { ok: true, message };
}

export async function renameOrgAction(name: string) {
  return run(() => api.renameOrg(name), "/", "Workspace name saved");
}

export async function inviteAction(email: string, role: Role) {
  return run(() => api.invite(email, role), "/settings/team", `Invitation sent to ${email}`);
}

export async function revokeInviteAction(id: string) {
  return run(() => api.revokeInvitation(id), "/settings/team", "Invitation revoked");
}

export async function changeRoleAction(userId: string, role: Role) {
  return run(() => api.changeRole(userId, role), "/settings/team", "Role updated");
}

export async function removeMemberAction(userId: string) {
  return run(() => api.removeMember(userId), "/settings/team", "Member removed");
}

export async function revokeSessionAction(id: string) {
  return run(() => api.revokeSession(id), "/settings/security", "Device signed out");
}

export async function revokeOtherSessionsAction() {
  return run(() => api.revokeOtherSessions(), "/settings/security", "Signed out of all other devices");
}

/** Signing out the current device from the sessions list ends this browser's session too. */
export async function revokeThisSessionAction(id: string) {
  await api.revokeSession(id).catch(() => undefined);
  await clearSession();
  redirect("/login?signed_out=1");
}

// Company profile, locations, notifications and billing details

export async function saveCompanyAction(body: CompanyProfileIn) {
  return run(() => api.saveCompany(body), "/settings/organization", "Company details saved");
}

export async function uploadLogoAction(form: FormData) {
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false as const, error: "Choose an image" };
  if (file.size > 2 * 1024 * 1024) return { ok: false as const, error: "The logo must be 2 MB or smaller" };
  const data_base64 = Buffer.from(await file.arrayBuffer()).toString("base64");
  return run(() => api.uploadLogo({ filename: file.name, content_type: file.type, data_base64 }), "/", "Logo updated");
}

export async function removeLogoAction() {
  return run(() => api.removeLogo(), "/", "Logo removed");
}

export async function saveLocationAction(id: string | null, body: LocationIn) {
  return run(() => (id ? api.updateLocation(id, body) : api.addLocation(body)), "/settings/organization", id ? "Location saved" : "Location added");
}

export async function removeLocationAction(id: string) {
  return run(() => api.removeLocation(id), "/settings/organization", "Location removed");
}

export async function saveNotificationPrefsAction(body: NotificationPrefsIn) {
  return run(() => api.saveNotificationPrefs(body), "/settings/notifications", "Notification settings saved");
}

export async function resetNotificationPrefsAction() {
  return run(() => api.resetNotificationPrefs(), "/settings/notifications", "Back to your role's defaults");
}

export async function testNotificationAction() {
  return run(() => api.testNotification(), "/settings/notifications", "Test email sent");
}

export async function saveBillingDetailsAction(body: BillingDetails) {
  return run(() => api.saveBillingDetails(body), "/settings/billing", "Billing details saved");
}

// Lanewise credit

/** Starts a Stripe Checkout for `amount` and returns the hosted page to send the browser to. */
export async function addCreditAction(amount: string): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  try {
    const { url } = await api.startCreditCheckout(amount);
    return { ok: true, url };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

/** Back from Stripe: adds the credit if the payment went through. */
export async function confirmCreditAction(sessionId: string) {
  try {
    const r = await api.confirmCredit(sessionId);
    revalidatePath("/settings/billing");
    return { ok: true as const, status: r.status, amount: r.amount ?? null };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false as const, error: e.message };
    throw e;
  }
}

export async function saveCreditAlertAction(value: string) {
  return run(() => api.updateWallet(value), "/settings/billing", "Low-credit alert saved");
}
