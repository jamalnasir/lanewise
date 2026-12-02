"use server";

import { headers } from "next/headers";

import { API_URL } from "@/lib/api";

/** Sends the customer's rating for a delivered load (no sign-in: the tracking link is the key). */
export async function sendFeedbackAction(
  token: string,
  body: { rating: number; nps: number | null; comment: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const h = await headers();
  const ip = h.get("x-forwarded-for") ?? h.get("x-real-ip");
  const res = await fetch(`${API_URL}/v1/public/track/${encodeURIComponent(token)}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(ip ? { "X-Forwarded-For": ip } : {}) },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  if (res.ok) return { ok: true };
  if (res.status === 429) return { ok: false, error: "Too many tries. Wait a little and send again." };
  const data = await res.json().catch(() => null);
  return { ok: false, error: data?.error?.message ?? "Your rating couldn't be saved. Try again." };
}
