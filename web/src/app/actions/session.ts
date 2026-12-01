"use server";

import { redirect } from "next/navigation";

import { api, authApi } from "@/lib/api";
import { clearSession, getRefreshToken, setSession } from "@/lib/session";

export async function signOutAction() {
  const refresh = await getRefreshToken();
  if (refresh) {
    // Best effort: even if the API is down, the cookies are cleared below.
    await authApi.logout(refresh).catch(() => undefined);
  }
  await clearSession();
  redirect("/login?signed_out=1");
}

export async function switchWorkspaceAction(tenantId: string) {
  const tokens = await api.switchWorkspace(tenantId);
  await setSession(tokens);
  redirect("/");
}
