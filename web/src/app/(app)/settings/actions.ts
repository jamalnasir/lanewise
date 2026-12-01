"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { ApiError, api, type Role } from "@/lib/api";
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
