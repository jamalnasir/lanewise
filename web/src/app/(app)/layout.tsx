import type { ReactNode } from "react";

import { CommandPalette } from "@/components/shell/CommandPalette";
import { Sidebar, type SidebarCounts } from "@/components/shell/Sidebar";
import { api, getMe } from "@/lib/api";

export default async function AppLayout({ children }: { children: ReactNode }) {
  // Redirects to /login when the session has ended (see lib/api.ts).
  const me = await getMe();
  // Badge counts; a failed lookup just hides the badges.
  const [exceptions, orders, returns, suggestions, inbox] = await Promise.allSettled([
    api.exceptions(),
    api.orders({ status: "open", limit: 1 }),
    api.returns({ status: "requested", limit: 1 }),
    api.suggestions({ status: "open", limit: 1 }),
    api.inboxCounts(),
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
      />
      <main className="my-3 mr-3 min-w-0 flex-1 rounded-[30px] bg-white px-10 pt-9 pb-10 shadow-card">{children}</main>
      <CommandPalette />
    </div>
  );
}
