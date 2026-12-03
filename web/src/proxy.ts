import { NextResponse, type NextRequest } from "next/server";

/**
 * Runs before every page request (Next.js 16 "proxy", formerly middleware).
 *
 *  - Public pages (sign-in, sign-up, password reset, invitations, the buyers' return page, public ETA links,
 *    the developer docs)
 *    pass through.
 *  - Signed-in pages need a session. If the access token is missing or about to expire, the
 *    refresh token is exchanged for a new pair here, and the new access token is handed to
 *    the page in the same request, so the user never sees an expiry.
 *  - No session: redirect to /login?next=<where they were going>.
 *
 * This is an optimistic check for routing; the API verifies every token on every call.
 */

const ACCESS = "lw_at";
const REFRESH = "lw_rt";
const API_URL = process.env.API_URL ?? "http://localhost:8000";
const PUBLIC = ["/login", "/signup", "/forgot-password", "/reset-password", "/invite", "/dev/mailbox", "/return", "/track", "/developers", "/portal"];
const REFRESH_AHEAD_SECONDS = 60;

function isPublic(pathname: string) {
  return PUBLIC.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** Seconds until the JWT expires (no signature check: the API does that). */
function secondsLeft(token: string | undefined): number {
  if (!token) return 0;
  try {
    const payload = token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
    const { exp } = JSON.parse(atob(payload)) as { exp: number };
    return exp - Math.floor(Date.now() / 1000);
  } catch {
    return 0;
  }
}

function toLogin(request: NextRequest) {
  const url = new URL("/login", request.url);
  const next = request.nextUrl.pathname + request.nextUrl.search;
  if (next !== "/") url.searchParams.set("next", next);
  const res = NextResponse.redirect(url);
  res.cookies.delete(ACCESS);
  res.cookies.delete(REFRESH);
  return res;
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const access = request.cookies.get(ACCESS)?.value;
  const refresh = request.cookies.get(REFRESH)?.value;

  if (isPublic(pathname)) {
    // The API rejected this session (signed out elsewhere, removed from the workspace, stolen
    // token detected). The access cookie may still look unexpired, so clear both cookies here;
    // otherwise /login would bounce back to / and loop.
    if (pathname === "/login" && request.nextUrl.searchParams.has("ended")) {
      const res = NextResponse.next();
      res.cookies.delete(ACCESS);
      res.cookies.delete(REFRESH);
      return res;
    }
    // Already signed in? Skip the sign-in and sign-up forms.
    if ((pathname === "/login" || pathname === "/signup") && secondsLeft(access) > REFRESH_AHEAD_SECONDS) {
      return NextResponse.redirect(new URL("/", request.url));
    }
    return NextResponse.next();
  }

  if (secondsLeft(access) > REFRESH_AHEAD_SECONDS) return NextResponse.next();
  if (!refresh) return toLogin(request);

  let tokens: { access_token: string; expires_in: number; refresh_token: string; refresh_expires_at: string };
  try {
    const res = await fetch(`${API_URL}/v1/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": request.headers.get("user-agent") ?? "" },
      body: JSON.stringify({ refresh_token: refresh }),
      cache: "no-store",
    });
    if (!res.ok) return toLogin(request);
    tokens = await res.json();
  } catch {
    // API unreachable: let the page render and show its own "cannot reach the API" state.
    return NextResponse.next();
  }

  // Hand the new access token to this request's server components...
  request.cookies.set(ACCESS, tokens.access_token);
  const response = NextResponse.next({ request: { headers: request.headers } });
  // ...and store both cookies in the browser for the next ones.
  const secure = process.env.NODE_ENV === "production";
  const base = { httpOnly: true, secure, sameSite: "lax" as const, path: "/" };
  response.cookies.set(ACCESS, tokens.access_token, { ...base, maxAge: tokens.expires_in });
  response.cookies.set(REFRESH, tokens.refresh_token, {
    ...base,
    maxAge: Math.max(0, Math.floor((new Date(tokens.refresh_expires_at).getTime() - Date.now()) / 1000)),
  });
  return response;
}

export const config = {
  // Everything except Next internals and static files (anything with a file extension).
  matcher: ["/((?!_next/static|_next/image|.*\\.[a-zA-Z0-9]+$).*)"],
};
