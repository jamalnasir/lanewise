import "server-only";

import { cookies } from "next/headers";

/**
 * The browser never sees tokens from JavaScript: both live in httpOnly cookies that only
 * the Next.js server reads. The server calls the API with `Authorization: Bearer <access>`.
 * src/proxy.ts refreshes the access token shortly before it expires.
 */
export const ACCESS_COOKIE = "lw_at";
export const REFRESH_COOKIE = "lw_rt";

export type Tokens = {
  access_token: string;
  expires_in: number;
  refresh_token: string;
  refresh_expires_at: string;
};

const secure = process.env.NODE_ENV === "production";

export function cookieOptions(maxAgeSeconds: number) {
  return { httpOnly: true, secure, sameSite: "lax" as const, path: "/", maxAge: maxAgeSeconds };
}

export function refreshMaxAge(tokens: Tokens) {
  return Math.max(0, Math.floor((new Date(tokens.refresh_expires_at).getTime() - Date.now()) / 1000));
}

/** Store a new session. Only callable from Server Actions and Route Handlers. */
export async function setSession(tokens: Tokens) {
  const jar = await cookies();
  jar.set(ACCESS_COOKIE, tokens.access_token, cookieOptions(tokens.expires_in));
  jar.set(REFRESH_COOKIE, tokens.refresh_token, cookieOptions(refreshMaxAge(tokens)));
}

export async function clearSession() {
  const jar = await cookies();
  jar.delete(ACCESS_COOKIE);
  jar.delete(REFRESH_COOKIE);
}

export async function getAccessToken() {
  return (await cookies()).get(ACCESS_COOKIE)?.value;
}

export async function getRefreshToken() {
  return (await cookies()).get(REFRESH_COOKIE)?.value;
}
