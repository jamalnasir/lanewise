"use server";

import { ApiError, api } from "@/lib/api";

export async function emailContactAction(
  customerId: string,
  contactId: string | null,
  body: string,
): Promise<{ ok: true; to: string; name: string } | { ok: false; error: string }> {
  try {
    const r = await api.emailCustomer(customerId, { contact_id: contactId, body });
    return { ok: true, ...r };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}
