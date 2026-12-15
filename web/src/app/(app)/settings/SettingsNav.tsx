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

type Item = { href: string; label: string; icon: LucideIcon; planned?: boolean };

/** Thirteen settings pages in four groups, so each is easy to find. */
const groups: { title: string; items: Item[] }[] = [
  {
    title: "Company",
    items: [
      { href: "/settings/organization", label: "Organization", icon: Building2 },
      { href: "/settings/team", label: "Team & roles", icon: Users },
      { href: "/settings/billing", label: "Billing", icon: CreditCard },
      { href: "/settings/security", label: "Security", icon: ShieldCheck },
      { href: "/settings/audit", label: "Audit logs", icon: FileClock },
    ],
  },
  {
    title: "Shipping",
    items: [
      { href: "/settings/carriers", label: "Carriers", icon: Truck },
      { href: "/settings/shipping-rules", label: "Shipping rules", icon: ListOrdered },
      { href: "/settings/sensors", label: "Sensors", icon: Thermometer },
      { href: "/settings/predictions", label: "Predictions", icon: BrainCircuit },
    ],
  },
  {
    title: "Connections",
    items: [
      { href: "/settings/integrations", label: "Integrations", icon: Plug },
      { href: "/settings/developers", label: "API and webhooks", icon: KeyRound },
      { href: "/settings/ai", label: "AI & automation", icon: Sparkles },
    ],
  },
  { title: "You", items: [{ href: "/settings/notifications", label: "Notifications", icon: Bell }] },
];

export function SettingsNav({ role, access }: { role: string; access: Access }) {
  const pathname = usePathname();
  const shown = groups
    .map((g) => ({ ...g, items: g.items.filter((i) => settingsAllowed(i.href, role, access)) }))
    .filter((g) => g.items.length > 0);
  return (
    <nav aria-label="Settings" className="flex shrink-0 gap-4 overflow-x-auto lg:w-[220px] lg:flex-col lg:gap-5">
      {shown.map((g) => (
        <div key={g.title} className="flex shrink-0 gap-0.5 lg:flex-col">
          <p className="eyebrow hidden px-2.5 pb-1 lg:block">{g.title}</p>
          {g.items.map(({ href, label, icon: Icon, planned }) => {
            const active = pathname === href || pathname.startsWith(`${href}/`);
            const cls = clsx(
              "flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-[13px] whitespace-nowrap transition-colors",
              active ? "bg-brand-50 font-medium text-brand-600" : "text-ink-2 hover:bg-panel-2",
              planned && "pointer-events-none opacity-45",
            );
            const icon = <Icon size={16} className={active ? "text-brand" : "text-faint"} />;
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
        </div>
      ))}
    </nav>
  );
}
