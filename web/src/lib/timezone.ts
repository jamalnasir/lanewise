import "server-only";

import { cookies } from "next/headers";
import { cache } from "react";

/** Set by the browser (components/TimeZone.tsx) to its IANA time zone, e.g. "Asia/Dubai". */
export const TZ_COOKIE = "lw_tz";
/** Until the browser has said (first visit), or for a value that isn't a real time zone. */
export const DEFAULT_TZ = process.env.DEFAULT_TIME_ZONE || "UTC";

export function validTimeZone(tz: string | undefined): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The viewer's time zone for this request (deduplicated within one render). */
export const getTimeZone = cache(async (): Promise<string> => {
  const tz = (await cookies()).get(TZ_COOKIE)?.value;
  return validTimeZone(tz) ? tz : DEFAULT_TZ;
});
