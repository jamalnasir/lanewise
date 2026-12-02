import type { ReactNode } from "react";

import { SettingsTopbar } from "@/components/settings/SettingsTopbar";

import { SettingsNav } from "./SettingsNav";

export default function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SettingsTopbar />
      {/* The settings menu runs the full height of the page, beside the section. */}
      <div className="flex flex-col gap-5 lg:flex-row lg:items-stretch lg:gap-6">
        <SettingsNav />
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </>
  );
}
