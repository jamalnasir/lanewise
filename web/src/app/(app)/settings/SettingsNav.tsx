"use client";

import clsx from "clsx";
import {
  BrainCircuit,
  Bell,
  Building2,
  CreditCard,
  FileClock,
  KeyRound,
  ListOrdered,
  Plug,
  ShieldCheck,
  Sparkles,
  Thermometer,
  Truck,
  Users,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { settingsAllowed, type Access } from "@/lib/roles";

const items: { href: string; label: string; icon: LucideIcon; planned?: boolean }[] = [
  { href: "/settings/organization", label: "Organization", icon: Building2 },
  { href: "/settings/team", label: "Team & roles", icon: Users },
  { href: "/settings/carriers", label: "Carriers", icon: Truck },
  { href: "/settings/shipping-rules", label: "Shipping rules", icon: ListOrdered },
  { href: "/settings/notifications", label: "Notifications", icon: Bell },
  { href: "/settings/integrations", label: "Integrations", icon: Plug },
  { href: "/settings/developers", label: "API and webhooks", icon: KeyRound },
  { href: "/settings/ai", label: "AI & automation", icon: Sparkles },
  { href: "/settings/predictions", label: "Predictions", icon: BrainCircuit },
  { href: "/settings/sensors", label: "Sensors", icon: Thermometer },
  { href: "/settings/billing", label: "Billing", icon: CreditCard },
  { href: "/settings/security", label: "Security", icon: ShieldCheck },
  { href: "/settings/audit", label: "Audit logs", icon: FileClock },
];

export function SettingsNav({ role, access }: { role: string; access: Access }) {
  const pathname = usePathname();
  const shown = items.filter((i) => settingsAllowed(i.href, role, access));
  return (
    <nav aria-label="Settings" className="flex shrink-0 gap-1 overflow-x-auto rounded-3xl bg-panel p-2 lg:w-[232px] lg:flex-col lg:self-stretch">
      {shown.map(({ href, label, icon: Icon, planned }) => {
        const active = pathname === href || pathname.startsWith(`${href}/`);
        const cls = clsx(
          "flex h-[42px] shrink-0 items-center gap-3 rounded-[14px] px-3 text-[13px] whitespace-nowrap transition-colors",
          active ? "bg-white font-medium text-ink shadow-card" : "text-ink-2 hover:bg-white/70",
          planned && "pointer-events-none opacity-45",
        );
        const icon = <Icon size={18} className={active ? "text-brand" : "text-ink-2"} />;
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
