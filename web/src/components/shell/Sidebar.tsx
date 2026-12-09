"use client";

import clsx from "clsx";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  Box,
  Building2,
  Car,
  FileText,
  LayoutGrid,
  Map,
  MessageSquareText,
  Route,
  Send,
  Settings,
  ShoppingBag,
  Sparkles,
  TriangleAlert,
  Truck,
  Undo2,
  Warehouse,
  type LucideIcon,
} from "lucide-react";

import { LanewiseMark } from "@/components/brand/Logo";
import { BRAND } from "@/lib/config";

import { can, type Access } from "@/lib/roles";

import { ProfileMenu, type ProfileMenuProps } from "./ProfileMenu";

/** Live counts shown as badges: open exceptions, orders to ship, return requests to review,
 *  open agent suggestions, unread conversations. */
export type SidebarCounts = { exceptions: number; orders: number; returns: number; agents: number; inbox: number };

type Item = { href: string; area?: string; label: string; icon: LucideIcon; badgeKey?: keyof SidebarCounts; badgeTone?: "bad" | "dark"; planned?: boolean };

const sections: { title: string; items: Item[] }[] = [
  {
    title: "Operations",
    items: [
      { href: "/", area: "overview", label: "Overview", icon: LayoutGrid },
      { href: "/shipments", area: "shipments", label: "Shipments", icon: Box },
      { href: "/dispatch", area: "dispatch", label: "Dispatch", icon: Send },
      { href: "/tracking", area: "tracking", label: "Tracking", icon: Map },
      { href: "/routes", area: "dispatch", label: "Routes", icon: Route },
      { href: "/exceptions", area: "exceptions", label: "Exceptions", icon: TriangleAlert, badgeKey: "exceptions", badgeTone: "bad" },
      { href: "/orders", area: "warehouse", label: "Orders", icon: ShoppingBag, badgeKey: "orders", badgeTone: "dark" },
      { href: "/returns", area: "returns", label: "Returns", icon: Undo2, badgeKey: "returns", badgeTone: "dark" },
      { href: "/warehouse", area: "warehouse", label: "Warehouse", icon: Warehouse },
    ],
  },
  {
    title: "Network",
    items: [
      { href: "/drivers", area: "fleet", label: "Drivers", icon: Car },
      { href: "/vehicles", area: "fleet", label: "Vehicles", icon: Truck },
      { href: "/customers", area: "customers", label: "Customers", icon: Building2 },
      { href: "/inbox", area: "inbox", label: "Communication", icon: MessageSquareText, badgeKey: "inbox", badgeTone: "dark" },
    ],
  },
  {
    title: "Intelligence",
    items: [
      { href: "/agents", area: "agents", label: "AI agents", icon: Sparkles, badgeKey: "agents", badgeTone: "dark" },
      { href: "/analytics", area: "analytics", label: "Analytics", icon: BarChart3 },
      { href: "/documents", area: "documents", label: "Documents", icon: FileText },
    ],
  },
];

function isActive(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

function NavItem({ item, active, badge }: { item: Item; active: boolean; badge?: number }) {
  const Icon = item.icon;
  const cls = clsx(
    "flex h-10 items-center gap-3 rounded-xl px-3 text-[13px] transition-colors",
    active ? "bg-white font-medium text-ink shadow-card" : "text-ink-2 hover:bg-white/70",
    item.planned && "cursor-not-allowed opacity-45 hover:bg-transparent",
  );
  const inner = (
    <>
      <Icon size={18} strokeWidth={active ? 2.2 : 1.9} className={active ? "text-brand" : "text-[#8b8b95]"} />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.planned ? (
        <span className="text-[11px] text-faint">Soon</span>
      ) : badge ? (
        <span
          className={clsx(
            "num flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold text-white",
            item.badgeTone === "bad" ? "bg-bad" : "bg-ink",
          )}
        >
          {badge > 99 ? "99+" : badge}
        </span>
      ) : null}
    </>
  );
  return item.planned ? (
    <span className={cls} aria-disabled title={`${item.label} · planned`}>
      {inner}
    </span>
  ) : (
    <Link href={item.href} className={cls} aria-current={active ? "page" : undefined}>
      {inner}
    </Link>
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
  const visible = sections
    .map((s) => ({ ...s, items: s.items.filter((i) => !i.area || can(access, i.area)) }))
    .filter((s) => s.items.length > 0);
  return (
    <nav aria-label="Main" className="sticky top-0 z-40 flex h-dvh w-[232px] shrink-0 flex-col px-3 py-5">
      <Link href="/" className="mb-5 flex items-center gap-2.5 px-2" aria-label={BRAND.name}>
        <LanewiseMark size={36} title={BRAND.name} />
        <span className="text-[16px] font-semibold tracking-[-0.02em]">{BRAND.name}</span>
      </Link>
      <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {visible.map((section) => (
          <div key={section.title}>
            <p className="eyebrow mb-1.5 px-3">{section.title}</p>
            <div className="flex flex-col gap-0.5">
              {section.items.map((item) => (
                <NavItem
                  key={item.href}
                  item={item}
                  active={isActive(pathname, item.href)}
                  badge={item.badgeKey && counts ? counts[item.badgeKey] : undefined}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-col gap-1 border-t border-line-strong/60 pt-3">
        <NavItem item={{ href: "/settings", label: "Settings", icon: Settings }} active={pathname.startsWith("/settings")} />
        <div className="mt-1">
          <ProfileMenu user={user} role={role} workspace={workspace} workspaces={workspaces} />
        </div>
      </div>
    </nav>
  );
}
