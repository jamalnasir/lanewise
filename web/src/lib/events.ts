import { roleLabel } from "./roles";

type EventLike = { kind: string; detail: Record<string, unknown> };

const text: Record<string, (e: EventLike) => string> = {
  signup: () => "Created the workspace",
  login: () => "Signed in",
  login_failed: () => "Failed sign-in attempt",
  member_invited: (e) => `Invited ${e.detail.email} as ${roleLabel(String(e.detail.role))}`,
  invitation_accepted: () => "Joined the workspace",
  invitation_revoked: (e) => `Revoked the invitation for ${e.detail.email}`,
  role_changed: (e) => `Role changed from ${roleLabel(String(e.detail.before))} to ${roleLabel(String(e.detail.after))}`,
  member_removed: () => "Removed from the workspace",
  organization_renamed: (e) => `Renamed the workspace to ${e.detail.name}`,
  sessions_revoked: (e) => `Signed out ${e.detail.count} device${e.detail.count === "1" ? "" : "s"}`,
  password_reset: () => "Reset their password",
  password_reset_requested: () => "Asked for a password reset",
  refresh_reuse_detected: () => "Blocked a copied session token",
};

export function describeEvent(e: EventLike) {
  return (text[e.kind] ?? (() => e.kind.replace(/_/g, " ")))(e);
}

/** Events worth highlighting on the Security page. */
export const WARNING_EVENTS = new Set(["login_failed", "refresh_reuse_detected"]);

/** "Chrome on Windows" from a user-agent string (good enough for a device list). */
export function deviceName(ua: string) {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Firefox\//.test(ua)
          ? "Firefox"
          : /Safari\//.test(ua)
            ? "Safari"
            : /okhttp|Dalvik/i.test(ua)
              ? "Android app"
              : /CFNetwork|Darwin/i.test(ua)
                ? "iOS app"
                : /node|undici/i.test(ua)
                  ? "Server"
                  : "Browser";
  const os = /Windows/.test(ua)
    ? "Windows"
    : /iPhone/.test(ua)
      ? "iPhone"
      : /iPad/.test(ua)
        ? "iPad"
        : /Mac OS X|Macintosh/.test(ua)
          ? "macOS"
          : /Android/.test(ua)
            ? "Android"
            : /Linux/.test(ua)
              ? "Linux"
              : "";
  return os ? `${browser} on ${os}` : browser;
}
