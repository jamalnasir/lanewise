import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { LanewiseGlyph } from "@/components/brand/Logo";

export type NavGroup = {
  title: string;
  items: { href: string; label: string; badge?: string }[];
};

/** Public developer docs: top bar, a sticky section list on the left, wide reading column. */
export function DocsShell({ current, nav, children }: { current: "guide" | "reference" | "changelog"; nav: NavGroup[]; children: ReactNode }) {
  const tab = (href: string, label: string, on: boolean) => (
    <Link
      href={href}
      className={`flex h-8 items-center rounded-full px-3.5 text-[13px] font-medium transition ${on ? "bg-ink text-white" : "text-ink-2 hover:bg-panel-2"}`}
    >
      {label}
    </Link>
  );
  return (
    <div className="min-h-dvh bg-white text-ink">
      <header className="sticky top-0 z-20 border-b border-line bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1280px] items-center gap-4 px-5">
          <Link href="/developers" className="flex items-center gap-2">
            <span className="grid size-8 place-items-center rounded-xl bg-ink text-white">
              <LanewiseGlyph size={17} />
            </span>
            <span className="text-[15px] font-semibold tracking-[-0.01em]">Lanewise</span>
            <span className="text-[15px] text-muted">Developers</span>
          </Link>
          <nav className="ml-4 hidden items-center gap-1 sm:flex">
            {tab("/developers", "Guide", current === "guide")}
            {tab("/developers/reference", "API reference", current === "reference")}
            {tab("/developers/changelog", "Changelog", current === "changelog")}
          </nav>
          <Link
            href="/settings/developers"
            className="ml-auto flex h-8 items-center gap-1 rounded-full border border-line-strong px-3.5 text-[13px] font-medium hover:bg-panel"
          >
            Get an API key <ArrowUpRight size={13} />
          </Link>
        </div>
      </header>
      <div className="mx-auto flex max-w-[1280px] gap-10 px-5">
        <aside className="sticky top-14 hidden h-[calc(100dvh-56px)] w-[232px] shrink-0 overflow-y-auto py-8 lg:block">
          {nav.map((g) => (
            <div key={g.title} className="mb-6">
              <p className="eyebrow mb-2 px-2.5">{g.title}</p>
              <ul>
                {g.items.map((i) => (
                  <li key={i.href}>
                    <a
                      href={i.href}
                      className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-[13px] text-ink-2 hover:bg-panel hover:text-ink"
                    >
                      <span className="truncate">{i.label}</span>
                      {i.badge && <span className="num text-[11px] text-faint">{i.badge}</span>}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </aside>
        <main className="min-w-0 flex-1 py-10 pb-24">{children}</main>
      </div>
    </div>
  );
}

export const API_BASE = process.env.PUBLIC_API_URL ?? "http://localhost:8000";
