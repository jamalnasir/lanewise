import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata } from "next";
import type { ReactNode } from "react";

import { Sidebar } from "@/components/shell/Sidebar";
import { Toaster } from "@/components/shell/Toaster";
import { BRAND } from "@/lib/config";

import "./globals.css";

export const metadata: Metadata = {
  title: { default: BRAND.name, template: `%s · ${BRAND.name}` },
  description: "Shipping and logistics operations platform",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>
        <div className="flex min-h-dvh bg-rail">
          <Sidebar />
          <main className="my-3 mr-3 min-w-0 flex-1 rounded-[30px] bg-white px-10 pt-9 pb-10 shadow-card">
            {children}
          </main>
        </div>
        <Toaster />
      </body>
    </html>
  );
}
