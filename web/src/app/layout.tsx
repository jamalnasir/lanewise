import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata } from "next";
import type { ReactNode } from "react";

import { Toaster } from "@/components/shell/Toaster";
import { TimeZoneProvider } from "@/components/TimeZone";
import { BRAND } from "@/lib/config";
import { getTimeZone } from "@/lib/timezone";

import "./globals.css";

export const metadata: Metadata = {
  title: { default: BRAND.name, template: `%s · ${BRAND.name}` },
  description: "Shipping and logistics operations platform",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const tz = await getTimeZone();
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>
        <TimeZoneProvider value={tz}>
          {children}
          <Toaster />
        </TimeZoneProvider>
      </body>
    </html>
  );
}
