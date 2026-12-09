/** Display names and descriptions for workspace roles (mirrors backend identity.models.Role). */
export const ROLES = [
  { value: "owner", label: "Owner", description: "Created the workspace. Full access.", color: "#0e0e12" },
  { value: "admin", label: "Admin", description: "Full access, team and workspace settings", color: "#0e0e12" },
  { value: "operations_manager", label: "Operations Manager", description: "All operations and approvals", color: "#5b3cf2" },
  { value: "dispatcher", label: "Dispatcher", description: "Shipments, dispatch and routing", color: "#a78bfa" },
  { value: "customer_success", label: "Customer Success", description: "Customers and conversations", color: "#16a34a" },
  { value: "viewer", label: "Read only", description: "Dashboards and reports, no changes", color: "#c9c9d0" },
] as const;

export type RoleValue = (typeof ROLES)[number]["value"];

export const roleLabel = (role: string) => ROLES.find((r) => r.value === role)?.label ?? role;

/** Roles an admin can grant (ownership transfer is not available yet). */
export const ASSIGNABLE_ROLES = ROLES.filter((r) => r.value !== "owner");

export const isAdmin = (role: string) => role === "owner" || role === "admin";
export const canOperate = (role: string) => role !== "viewer";

/** Areas of the app a role can use (from GET /v1/auth/me): "edit", "view", or missing. */
export type Access = Partial<Record<string, "edit" | "view">>;

/** True when the role can use the area (to read, or with "edit" to change things). */
export const can = (access: Access | undefined, area: string, how: "view" | "edit" = "view") =>
  how === "view" ? access?.[area] !== undefined : access?.[area] === "edit";

/** Settings pages a role may open: notifications and security for everyone, shipping rules and
 *  sensors where the role manages them, the rest for admins. */
export function settingsAllowed(href: string, role: string, access: Access | undefined) {
  if (href.startsWith("/settings/notifications") || href.startsWith("/settings/security")) return true;
  if (href.startsWith("/settings/shipping-rules")) return can(access, "rules", "edit");
  if (href.startsWith("/settings/sensors")) return can(access, "sensors", "edit");
  return isAdmin(role);
}
