"use client";

import { Lock } from "lucide-react";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { settingsAllowed, type Access } from "@/lib/roles";

/** Shows the settings page only to roles that may open it (the API refuses the rest too). */
export function SettingsGate({ role, access, children }: { role: string; access: Access; children: ReactNode }) {
  const pathname = usePathname();
  if (settingsAllowed(pathname, role, access)) return <>{children}</>;
  return (
    <div className="flex flex-col items-center justify-center rounded-3xl bg-panel px-8 py-20 text-center">
      <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-bad shadow-card">
        <Lock size={22} />
      </span>
      <p className="text-[16px] font-medium">You don&apos;t have access to this</p>
      <p className="mt-1 max-w-md text-[13px] text-muted">These settings are for workspace admins. Ask one if you need a change.</p>
    </div>
  );
}
