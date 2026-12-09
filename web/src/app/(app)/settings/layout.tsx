import type { ReactNode } from "react";

import { SettingsTopbar } from "@/components/settings/SettingsTopbar";
import { getMe } from "@/lib/api";

import { SettingsGate } from "./SettingsGate";
import { SettingsNav } from "./SettingsNav";

export default async function SettingsLayout({ children }: { children: ReactNode }) {
  const me = await getMe();
  return (
    <>
      <SettingsTopbar />
      {/* The settings menu runs the full height of the page, beside the section. */}
      <div className="flex flex-col gap-5 lg:flex-row lg:items-stretch lg:gap-6">
        <SettingsNav role={me.role} access={me.access} />
        <div className="min-w-0 flex-1">
          <SettingsGate role={me.role} access={me.access}>
            {children}
          </SettingsGate>
        </div>
      </div>
    </>
  );
}
