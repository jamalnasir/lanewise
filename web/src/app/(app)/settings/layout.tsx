import type { ReactNode } from "react";

import { Topbar } from "@/components/shell/Topbar";

import { SettingsNav } from "./SettingsNav";

export default function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <Topbar breadcrumb="Settings" title="Settings" />
      <div className="grid grid-cols-[230px_1fr] gap-5">
        <SettingsNav />
        <div className="min-w-0">{children}</div>
      </div>
    </>
  );
}
