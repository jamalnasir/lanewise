"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, type ReactNode } from "react";

const TimeZoneContext = createContext("UTC");

/** The viewer's time zone, for formatting times in client components (lib/format.ts). */
export function useTimeZone() {
  return useContext(TimeZoneContext);
}

/**
 * Provides the time zone the server rendered with (from the lw_tz cookie), so text matches on
 * hydration. If the browser's own zone differs (first visit, travel, a server in another zone),
 * it stores the browser's zone in the cookie and re-renders once.
 */
export function TimeZoneProvider({ value, children }: { value: string; children: ReactNode }) {
  const router = useRouter();
  useEffect(() => {
    const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (browser && browser !== value) {
      document.cookie = `lw_tz=${encodeURIComponent(browser)}; path=/; max-age=31536000; samesite=lax`;
      router.refresh();
    }
  }, [value, router]);
  return <TimeZoneContext.Provider value={value}>{children}</TimeZoneContext.Provider>;
}
