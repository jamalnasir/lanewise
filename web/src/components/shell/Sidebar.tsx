"use client";

import clsx from "clsx";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  Box,
  Building2,
  CalendarClock,
  FileText,
  LayoutGrid,
  MessageSquareText,
  Route,
  Send,
  Settings,
  ShoppingBag,
  ShieldAlert,
  Sparkles,
  TriangleAlert,
  Truck,
  Undo2,
  type LucideIcon,
} from "lucide-react";

import { LanewiseMark } from "@/components/brand/Logo";
import { BRAND } from "@/lib/config";

import { ProfileMenu, type ProfileMenuProps } from "./ProfileMenu";

/** Live counts shown as badges: failed deliveries, orders to ship, return requests to review. */
export type SidebarCounts = { exceptions: number; orders: number; returns: number };

type Item = { href: string; label: string; icon: LucideIcon; badgeKey?: keyof SidebarCounts; planned?: boolean };

const groups: Item[][] = [
  [
    { href: "/", label: "Overview", icon: LayoutGrid },
    { href: "/shipments", label: "Shipments", icon: Box },
    { href: "/orders", label: "Orders", icon: ShoppingBag, badgeKey: "orders" },
    { href: "/returns", label: "Returns", icon: Undo2, badgeKey: "returns" },
    { href: "/dispatch", label: "Dispatch", icon: Send },
    { href: "/planning", label: "Planning", icon: CalendarClock, planned: true },
    { href: "/routes", label: "Route optimization", icon: Route },
    { href: "/shipments?view=exceptions", label: "Exceptions", icon: TriangleAlert, badgeKey: "exceptions" },
  ],
  [
    { href: "/compliance", label: "Compliance", icon: ShieldAlert, planned: true },
    { href: "/fleet", label: "Fleet", icon: Truck, planned: true },
    { href: "/customers", label: "Customers", icon: Building2 },
    { href: "/inbox", label: "Inbox", icon: MessageSquareText },
  ],
  [
    { href: "/agents", label: "Agents", icon: Sparkles, planned: true },
    { href: "/analytics", label: "Analytics", icon: BarChart3, planned: true },
    { href: "/documents", label: "Documents", icon: FileText, planned: true },
  ],
];

function isActive(pathname: string, href: string) {
  const path = href.split("?")[0]!;
  if (href.includes("?")) return false;
  return path === "/" ? pathname === "/" : pathname === path || pathname.startsWith(`${path}/`);
}

function RailItem({ item, active, badge }: { item: Item; active: boolean; badge?: number }) {
  const Icon = item.icon;
  const inner = (
    <>
      <Icon size={21} strokeWidth={active ? 2.2 : 1.9} />
      {badge ? (
        <span className="num absolute -top-1 -right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-bad px-1 text-[10.5px] font-semibold text-white ring-2 ring-rail">
          {badge > 99 ? "99+" : badge}
        </span>
      ) : null}
    </>
  );
  const cls = clsx(
    "relative flex h-11 w-11 items-center justify-center rounded-[14px] transition-colors",
    active ? "bg-white text-brand shadow-card" : "text-[#8b8b95] hover:bg-white/70 hover:text-ink",
    item.planned && "cursor-not-allowed opacity-45 hover:bg-transparent hover:text-[#8b8b95]",
  );
  if (item.planned) {
    return (
      <span className={cls} title={`${item.label} · planned`} aria-label={`${item.label} (planned)`} aria-disabled>
        {inner}
      </span>
    );
  }
  return (
    <Link href={item.href} className={cls} title={item.label} aria-label={item.label} aria-current={active ? "page" : undefined}>
      {inner}
    </Link>
  );
}

export function Sidebar({ user, role, workspace, workspaces, counts }: ProfileMenuProps & { counts: SidebarCounts | null }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Main" className="sticky top-0 flex h-dvh w-[84px] shrink-0 flex-col items-center py-5">
      <Link href="/" aria-label={BRAND.name} title={BRAND.name} className="mb-5 block rounded-[15px]">
        <LanewiseMark size={48} title={BRAND.name} />
      </Link>
      {/* Padding keeps the corner badges inside the scroll area, which clips overflow. */}
      <div className="-mx-2 flex min-h-0 flex-1 flex-col items-center gap-1 overflow-x-hidden overflow-y-auto px-2 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {groups.map((group, gi) => (
          <div key={gi} className="flex flex-col items-center gap-1.5">
            {gi > 0 && <span className="my-3 h-px w-7 bg-line-strong" />}
            {group.map((item) => (
              <RailItem key={item.href} item={item} active={isActive(pathname, item.href)} badge={item.badgeKey && counts ? counts[item.badgeKey] : undefined} />
            ))}
          </div>
        ))}
      </div>
      <div className="flex flex-col items-center gap-3 pt-3">
        <RailItem
          item={{ href: "/settings/organization", label: "Settings", icon: Settings }}
          active={pathname.startsWith("/settings")}
        />
        <ProfileMenu user={user} role={role} workspace={workspace} workspaces={workspaces} />
      </div>
    </nav>
  );
}
