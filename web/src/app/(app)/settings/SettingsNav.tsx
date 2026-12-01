"use client";

import clsx from "clsx";
import {
  Bell,
  Building2,
  CreditCard,
  FileClock,
  Plug,
  ShieldCheck,
  Sparkles,
  Truck,
  Users,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const items: { href: string; label: string; icon: LucideIcon; planned?: boolean }[] = [
  { href: "/settings/organization", label: "Organization", icon: Building2 },
  { href: "/settings/team", label: "Team & roles", icon: Users },
  { href: "/settings/carriers", label: "Carriers", icon: Truck },
  { href: "/settings/notifications", label: "Notifications", icon: Bell, planned: true },
  { href: "/settings/integrations", label: "Integrations", icon: Plug, planned: true },
  { href: "/settings/ai", label: "AI & automation", icon: Sparkles, planned: true },
  { href: "/settings/billing", label: "Billing", icon: CreditCard, planned: true },
  { href: "/settings/security", label: "Security", icon: ShieldCheck },
  { href: "/settings/audit", label: "Audit logs", icon: FileClock, planned: true },
];

export function SettingsNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Settings" className="self-start rounded-3xl bg-panel p-2">
      {items.map(({ href, label, icon: Icon, planned }) => {
        const active = pathname === href;
        const cls = clsx(
          "flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-[14.5px]",
          active ? "bg-white font-medium text-ink shadow-card" : "text-ink-2 hover:bg-white/70",
          planned && "pointer-events-none opacity-45",
        );
        const icon = <Icon size={17} className={active ? "text-brand" : "text-muted"} />;
        return planned ? (
          <span key={href} className={cls} aria-disabled title={`${label} · planned`}>
            {icon} {label}
          </span>
        ) : (
          <Link key={href} href={href} className={cls} aria-current={active ? "page" : undefined}>
            {icon} {label}
          </Link>
        );
      })}
    </nav>
  );
}
