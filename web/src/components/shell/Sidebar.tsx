"use client";

import clsx from "clsx";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, Box, Inbox, Settings, Users, Warehouse, type LucideIcon } from "lucide-react";

import { LanewiseMark } from "@/components/brand/Logo";
import { BRAND } from "@/lib/config";

import { can, type Access } from "@/lib/roles";

import { ProfileMenu, type ProfileMenuProps } from "./ProfileMenu";

/** Live counts shown as badges: open exceptions, orders to ship, return requests to review,
 *  open agent suggestions, unread conversations. */
export type SidebarCounts = { exceptions: number; orders: number; returns: number; agents: number; inbox: number };

type Page = { href: string; area: string; label: string; badgeKey?: keyof SidebarCounts };
type Area = { key: string; label: string; icon: LucideIcon; pages: Page[]; badgeKeys?: (keyof SidebarCounts)[] };

/**
 * Five areas instead of sixteen menu items. The area you're in opens to show its pages;
 * the others stay folded. Every page keeps its address.
 */
const AREAS: Area[] = [
  {
    key: "today",
    label: "Today",
    icon: Inbox,
    badgeKeys: ["exceptions", "agents"],
    pages: [
      { href: "/", area: "overview", label: "Needs you" },
      { href: "/exceptions", area: "exceptions", label: "Exceptions", badgeKey: "exceptions" },
    ],
  },
  {
    key: "shipments",
    label: "Shipments",
    icon: Box,
    pages: [
      { href: "/shipments", area: "shipments", label: "All shipments" },
      { href: "/dispatch", area: "dispatch", label: "Dispatch" },
      { href: "/tracking", area: "tracking", label: "Tracking" },
      { href: "/routes", area: "dispatch", label: "Routes" },
    ],
  },
  {
    key: "warehouse",
    label: "Warehouse",
    icon: Warehouse,
    badgeKeys: ["orders", "returns"],
    pages: [
      { href: "/orders", area: "warehouse", label: "Orders", badgeKey: "orders" },
      { href: "/warehouse", area: "warehouse", label: "Stock" },
      { href: "/returns", area: "returns", label: "Returns", badgeKey: "returns" },
    ],
  },
  {
    key: "network",
    label: "Network",
    icon: Users,
    badgeKeys: ["inbox"],
    pages: [
      { href: "/customers", area: "customers", label: "Customers" },
      { href: "/drivers", area: "fleet", label: "Drivers" },
      { href: "/vehicles", area: "fleet", label: "Vehicles" },
      { href: "/inbox", area: "inbox", label: "Communication", badgeKey: "inbox" },
    ],
  },
  {
    key: "insights",
    label: "Insights",
    icon: BarChart3,
    badgeKeys: ["agents"],
    pages: [
      { href: "/overview", area: "overview", label: "Overview" },
      { href: "/analytics", area: "analytics", label: "Analytics" },
      { href: "/agents", area: "agents", label: "AI agents", badgeKey: "agents" },
      { href: "/documents", area: "documents", label: "Documents" },
    ],
  },
];

function isActive(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

function Badge({ n, tone = "dark" }: { n: number; tone?: "dark" | "bad" | "brand" }) {
  return (
    <span
      className={clsx(
        "num flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold",
        tone === "bad" ? "bg-bad text-white" : tone === "brand" ? "bg-brand text-white" : "bg-panel-2 text-ink-2",
      )}
    >
      {n > 99 ? "99+" : n}
    </span>
  );
}

export function Sidebar({
  user,
  role,
  workspace,
  workspaces,
  counts,
  access,
}: ProfileMenuProps & { counts: SidebarCounts | null; access: Access }) {
  const pathname = usePathname();
  // Only the pages this role can use (the API refuses the rest as well).
  const areas = AREAS.map((a) => ({ ...a, pages: a.pages.filter((p) => can(access, p.area)) })).filter((a) => a.pages.length > 0);
  const current = areas.find((a) => a.pages.some((p) => isActive(pathname, p.href)))?.key;
  const settingsActive = pathname.startsWith("/settings");

  return (
    <nav aria-label="Main" className="sticky top-0 z-40 flex h-dvh w-[232px] shrink-0 flex-col border-r border-line bg-rail px-3 py-4">
      <Link href="/" className="mb-5 flex items-center gap-2.5 px-2" aria-label={BRAND.name}>
        <LanewiseMark size={30} title={BRAND.name} />
        <span className="text-[15px] font-semibold tracking-[-0.01em]">{BRAND.name}</span>
      </Link>

      <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {areas.map((a) => {
          const open = a.key === current;
          const Icon = a.icon;
          const total = counts ? (a.badgeKeys ?? []).filter((k) => a.pages.some((p) => p.badgeKey === k)).reduce((n, k) => n + counts[k], 0) : 0;
          return (
            <div key={a.key} className={clsx(open && "mb-1.5")}>
              <Link
                href={a.pages[0].href}
                aria-current={open ? "true" : undefined}
                className={clsx(
                  "flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors",
                  open ? "font-medium text-ink" : "text-ink-2 hover:bg-panel-2",
                )}
              >
                <Icon size={17} strokeWidth={open ? 2.2 : 1.9} className={open ? "text-brand" : "text-faint"} />
                <span className="min-w-0 flex-1 truncate">{a.label}</span>
                {!open && total > 0 && <Badge n={total} tone={a.key === "today" ? "brand" : "dark"} />}
              </Link>
              {open && (
                <div className="mt-0.5 ml-[18px] flex flex-col gap-0.5 border-l border-line pl-2.5">
                  {a.pages.map((p) => {
                    const active = isActive(pathname, p.href);
                    const n = p.badgeKey && counts ? counts[p.badgeKey] : 0;
                    return (
                      <Link
                        key={p.href}
                        href={p.href}
                        aria-current={active ? "page" : undefined}
                        className={clsx(
                          "flex h-8 items-center gap-2 rounded-md px-2.5 text-[13px] transition-colors",
                          active ? "bg-white font-medium text-ink shadow-card" : "text-muted hover:bg-panel-2 hover:text-ink",
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate">{p.label}</span>
                        {n > 0 && <Badge n={n} tone={p.badgeKey === "exceptions" ? "bad" : "dark"} />}
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}

        <button
          type="button"
          onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, ctrlKey: true }))}
          className="mt-4 flex h-9 items-center gap-2 rounded-lg border border-dashed border-line-strong px-2.5 text-left text-[12px] text-muted hover:bg-white"
          title="Search, jump to a page or run a command"
        >
          <span className="flex-1">Find or do anything</span>
          <kbd className="rounded border border-line bg-white px-1.5 font-sans text-[11px]">Ctrl K</kbd>
        </button>
      </div>

      <div className="mt-3 flex flex-col gap-1 border-t border-line pt-3">
        <Link
          href="/settings"
          aria-current={settingsActive ? "page" : undefined}
          className={clsx(
            "flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors",
            settingsActive ? "bg-white font-medium text-ink shadow-card" : "text-ink-2 hover:bg-panel-2",
          )}
        >
          <Settings size={17} strokeWidth={settingsActive ? 2.2 : 1.9} className={settingsActive ? "text-brand" : "text-faint"} />
          Settings
        </Link>
        <div className="mt-1">
          <ProfileMenu user={user} role={role} workspace={workspace} workspaces={workspaces} />
        </div>
      </div>
    </nav>
  );
}
