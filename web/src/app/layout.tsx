import { GeistMono } from "geist/font/mono";
import type { Metadata } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";

import { Toaster } from "@/components/shell/Toaster";
import { TimeZoneProvider } from "@/components/TimeZone";
import { BRAND } from "@/lib/config";
import { getTimeZone } from "@/lib/timezone";

import "./globals.css";

// Inter for the interface: a plain, widely used UI typeface, self-hosted (no request to Google).
// Geist Mono stays for IDs and figures.
const inter = localFont({
  src: [
    { path: "../../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2", weight: "100 900", style: "normal" },
    { path: "../../node_modules/@fontsource-variable/inter/files/inter-latin-wght-italic.woff2", weight: "100 900", style: "italic" },
  ],
  variable: "--font-inter",
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: BRAND.name, template: `%s · ${BRAND.name}` },
  description: "Shipping and logistics operations platform",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const tz = await getTimeZone();
  return (
    <html lang="en" className={`${inter.variable} ${GeistMono.variable}`}>
      <body>
        <TimeZoneProvider value={tz}>
          {children}
          <Toaster />
        </TimeZoneProvider>
      </body>
    </html>
  );
}
