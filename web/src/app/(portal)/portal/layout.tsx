import type { ReactNode } from "react";

import { LanewiseGlyph } from "@/components/brand/Logo";
import { TimeZoneProvider } from "@/components/TimeZone";
import { getTimeZone } from "@/lib/timezone";

/** The customer portal: a 3PL's clients, signed in with portal accounts (not staff ones).
 * No app chrome; times show in the visitor's own time zone. */
export default async function PortalLayout({ children }: { children: ReactNode }) {
  const tz = await getTimeZone();
  return (
    <TimeZoneProvider value={tz}>
      <div className="min-h-dvh bg-canvas px-4 py-8">
        {children}
        <p className="mt-10 flex items-center justify-center gap-1.5 text-[12px] text-faint">
          <LanewiseGlyph size={14} /> Customer portal by Lanewise
        </p>
      </div>
    </TimeZoneProvider>
  );
}
