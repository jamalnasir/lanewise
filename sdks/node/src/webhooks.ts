/**
 * Checking that a webhook really came from Lanewise.
 *
 *   const event = webhooks.constructEvent(rawBody, req.headers["lanewise-signature"], secret);
 *
 * Lanewise-Signature is `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`, keyed with
 * the endpoint's secret from Settings › Developers. Always check the raw bytes, before parsing.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import { LanewiseError } from "./errors.js";

export const DEFAULT_TOLERANCE = 300; // seconds

export class SignatureVerificationError extends LanewiseError {
  override name = "SignatureVerificationError";
}

export function verify(secret: string, header: string | undefined, rawBody: string | Uint8Array, tolerance = DEFAULT_TOLERANCE): boolean {
  const parts = Object.fromEntries(
    (header ?? "")
      .split(",")
      .filter((p) => p.includes("="))
      .map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]),
  );
  const t = parts.t ?? "";
  const sig = parts.v1 ?? "";
  if (!/^\d+$/.test(t) || !sig || Math.abs(Date.now() / 1000 - Number(t)) > tolerance) return false;
  const expected = createHmac("sha256", secret).update(`${t}.`).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type WebhookEvent = { id: string; type: string; created_at: string; data: Record<string, unknown> };

/** The event, after checking its signature; throws SignatureVerificationError. */
export function constructEvent(rawBody: string | Uint8Array, header: string | undefined, secret: string, tolerance = DEFAULT_TOLERANCE): WebhookEvent {
  if (!verify(secret, header, rawBody, tolerance)) {
    throw new SignatureVerificationError("Webhook signature didn't match, or is older than allowed");
  }
  const text = typeof rawBody === "string" ? rawBody : Buffer.from(rawBody).toString("utf8");
  return JSON.parse(text) as WebhookEvent;
}
