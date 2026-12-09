import type { ReactNode } from "react";

import { CommandPalette } from "@/components/shell/CommandPalette";
import { Sidebar, type SidebarCounts } from "@/components/shell/Sidebar";
import { api, getMe } from "@/lib/api";
import { can } from "@/lib/roles";

export default async function AppLayout({ children }: { children: ReactNode }) {
  // Redirects to /login when the session has ended (see lib/api.ts).
  const me = await getMe();
  // Badge counts, for the areas this role can see; a failed lookup just hides the badges.
  const none = Promise.reject(new Error("not this role's area"));
  none.catch(() => undefined);
  const [exceptions, orders, returns, suggestions, inbox] = await Promise.allSettled([
    can(me.access, "exceptions") ? api.exceptions() : none,
    can(me.access, "warehouse") ? api.orders({ status: "open", limit: 1 }) : none,
    can(me.access, "returns") ? api.returns({ status: "requested", limit: 1 }) : none,
    can(me.access, "agents") ? api.suggestions({ status: "open", limit: 1 }) : none,
    can(me.access, "inbox") ? api.inboxCounts() : none,
  ]);
  const counts: SidebarCounts | null =
    exceptions.status === "fulfilled"
      ? {
          exceptions: exceptions.value.counts.critical + exceptions.value.counts.high,
          orders: orders.status === "fulfilled" ? orders.value.counts.open : 0,
          returns: returns.status === "fulfilled" ? returns.value.counts.requested : 0,
          agents: suggestions.status === "fulfilled" ? suggestions.value.open : 0,
          inbox: inbox.status === "fulfilled" ? inbox.value.unread : 0,
        }
      : null;
  return (
    <div className="flex min-h-dvh bg-rail">
      <Sidebar
        user={{ name: me.user.name, email: me.user.email }}
        role={me.role}
        workspace={{ id: me.organization.id, name: me.organization.name }}
        workspaces={me.workspaces.map((w) => ({ id: w.tenant_id, name: w.name, role: w.role }))}
        counts={counts}
        access={me.access}
      />
      <main className="my-2 mr-2 min-w-0 flex-1 rounded-[28px] bg-white px-7 pt-6 pb-7 shadow-card">{children}</main>
      <CommandPalette />
    </div>
  );
}
