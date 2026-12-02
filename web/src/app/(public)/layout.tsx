import type { ReactNode } from "react";

import { LanewiseGlyph } from "@/components/brand/Logo";
import { TimeZoneProvider } from "@/components/TimeZone";
import { getTimeZone } from "@/lib/timezone";

/** Pages for people outside the workspace (buyers, ETA links): no sign-in, no app chrome.
 * The time-zone provider stores the visitor's own zone on first visit, so times (ETAs, windows)
 * show in their local time rather than UTC. */
export default async function PublicLayout({ children }: { children: ReactNode }) {
  const tz = await getTimeZone();
  return (
    <TimeZoneProvider value={tz}>
      <div className="min-h-dvh bg-canvas px-4 py-10">
        <main className="mx-auto w-full max-w-[560px]">{children}</main>
        <p className="mt-10 flex items-center justify-center gap-1.5 text-[12px] text-faint">
          <LanewiseGlyph size={14} /> Shipping handled with Lanewise
        </p>
      </div>
    </TimeZoneProvider>
  );
}
