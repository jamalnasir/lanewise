import type { ReactNode } from "react";

import { LanewiseGlyph } from "@/components/brand/Logo";

/** Pages for people outside the workspace (buyers): no sign-in, no app chrome. */
export default function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-canvas px-4 py-10">
      <main className="mx-auto w-full max-w-[560px]">{children}</main>
      <p className="mt-10 flex items-center justify-center gap-1.5 text-[12.5px] text-faint">
        <LanewiseGlyph size={14} /> Returns handled with Lanewise
      </p>
    </div>
  );
}
