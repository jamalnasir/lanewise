"use server";

import { ApiError, api, type SearchResults } from "@/lib/api";

/** Global search for the command palette. */
export async function searchAction(q: string): Promise<{ ok: true; value: SearchResults } | { ok: false; error: string }> {
  try {
    return { ok: true, value: await api.search(q.slice(0, 100)) };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}
