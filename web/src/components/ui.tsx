import clsx from "clsx";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import {
  AlertTriangle,
  Building2,
  Box,
  CheckCircle2,
  Clock3,
  Leaf,
  Package,
  ShieldCheck,
  Store,
  Truck,
  UserCheck,
  XCircle,
  Zap,
} from "lucide-react";

import { hash, initials } from "@/lib/format";

/* ---------- Buttons ---------- */

type Variant = "primary" | "dark" | "outline" | "ghost" | "soft";
type Size = "sm" | "md";

const buttonBase =
  "inline-flex items-center justify-center gap-2 rounded-full font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50 disabled:pointer-events-none";
const buttonVariants: Record<Variant, string> = {
  primary: "bg-brand text-white hover:bg-brand-600 shadow-[0_6px_16px_-6px_color-mix(in_srgb,var(--color-brand)_60%,transparent)]",
  dark: "bg-ink text-white hover:bg-ink-2",
  outline: "bg-white text-ink border border-line-strong hover:bg-panel",
  ghost: "text-ink-2 hover:bg-panel",
  soft: "bg-white text-ink hover:bg-brand-50",
};
const buttonSizes: Record<Size, string> = {
  sm: "h-9 px-4 text-[12.5px]",
  md: "h-11 px-5 text-[13px]",
};

export function buttonClass(variant: Variant = "outline", size: Size = "md", className?: string) {
  return clsx(buttonBase, buttonVariants[variant], buttonSizes[size], className);
}

export function Button({
  variant = "outline",
  size = "md",
  className,
  ...props
}: ComponentProps<"button"> & { variant?: Variant; size?: Size }) {
  return <button className={buttonClass(variant, size, className)} {...props} />;
}

export function ButtonLink({
  variant = "outline",
  size = "md",
  className,
  ...props
}: ComponentProps<typeof Link> & { variant?: Variant; size?: Size }) {
  return <Link className={buttonClass(variant, size, className)} {...props} />;
}

/* ---------- Surfaces ---------- */

export function Panel({ className, ...props }: ComponentProps<"section">) {
  return <section className={clsx("rounded-3xl bg-panel", className)} {...props} />;
}

export function Card({ className, ...props }: ComponentProps<"div">) {
  return <div className={clsx("rounded-2xl bg-white shadow-card", className)} {...props} />;
}

export function Eyebrow({ className, ...props }: ComponentProps<"p">) {
  return <p className={clsx("eyebrow", className)} {...props} />;
}

/* ---------- Pills & chips ---------- */

export type Tone = "neutral" | "brand" | "brandSolid" | "ok" | "warn" | "bad" | "lime" | "dark";

const toneClass: Record<Tone, string> = {
  neutral: "bg-panel-2 text-ink-2",
  brand: "bg-info-bg text-brand",
  brandSolid: "bg-brand text-white",
  ok: "bg-ok-bg text-ok",
  warn: "bg-warn-bg text-warn",
  bad: "bg-bad-bg text-bad",
  lime: "bg-lime text-lime-ink",
  dark: "bg-ink text-white",
};

export function Pill({
  tone = "neutral",
  icon,
  className,
  children,
}: {
  tone?: Tone;
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium whitespace-nowrap",
        toneClass[tone],
        className,
      )}
    >
      {icon}
      {children}
    </span>
  );
}

export function Count({ children, active }: { children: ReactNode; active?: boolean }) {
  return (
    <span
      className={clsx(
        "num rounded-full px-2 py-0.5 text-[11.5px] font-medium",
        active ? "bg-ink text-white" : "bg-panel-2 text-muted",
      )}
    >
      {children}
    </span>
  );
}

/* ---------- Identity ---------- */

const avatarPalette = [
  "bg-[#fde2d4] text-[#8a3b12]",
  "bg-[#dbeafe] text-[#1e3a8a]",
  "bg-[#e0e7ff] text-[#3730a3]",
  "bg-[#dcfce7] text-[#14532d]",
  "bg-[#fae8ff] text-[#701a75]",
  "bg-[#fef3c7] text-[#78350f]",
  "bg-[#e5e7eb] text-[#1f2937]",
];

/** A driver's uploaded headshot, if they have one (for `Avatar`'s `src`). */
export function driverPhoto(d: { id: string; has_photo?: boolean; photo_version?: string } | null | undefined): string | null {
  return d?.has_photo ? `/api/drivers/${d.id}/photo?v=${d.photo_version ?? ""}` : null;
}

/** The headshot of a shipment's driver, if they have one. */
export function shipmentDriverPhoto(s: { driver_id?: string | null; driver_photo_version?: string } | null | undefined): string | null {
  return s?.driver_id && s.driver_photo_version ? `/api/drivers/${s.driver_id}/photo?v=${s.driver_photo_version}` : null;
}

export function Avatar({ name, size = 36, className, src }: { name: string; size?: number; className?: string; src?: string | null }) {
  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- served by our own route with the session cookie
      <img
        src={src}
        alt=""
        aria-hidden
        className={clsx("inline-block shrink-0 rounded-full bg-panel-2 object-cover", className)}
        style={{ width: size, height: size }}
        draggable={false}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={clsx(
        "inline-flex shrink-0 items-center justify-center rounded-full font-semibold",
        avatarPalette[hash(name) % avatarPalette.length],
        className,
      )}
      style={{ width: size, height: size, fontSize: size * 0.36 }}
    >
      {initials(name)}
    </span>
  );
}

const markPalette = ["#6d4cff", "#f59e0b", "#16a34a", "#111114", "#a78bfa", "#ef4444", "#334155", "#84cc16"];
const markIcons = [Box, Store, Zap, ShieldCheck, Package, Building2, Leaf, Truck];

export function CompanyMark({ name, size = 32 }: { name: string; size?: number }) {
  const h = hash(name);
  const Icon = markIcons[h % markIcons.length]!;
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-[10px] text-white"
      style={{ width: size, height: size, background: markPalette[(h >> 3) % markPalette.length] }}
    >
      <Icon size={size * 0.5} strokeWidth={2.2} />
    </span>
  );
}

/** The violet "agent" orb used to mark AI-generated content. */
export function AgentOrb({ size = 26 }: { size?: number }) {
  return (
    <span
      aria-hidden
      className="relative inline-flex shrink-0 items-center justify-center rounded-full bg-ink"
      style={{ width: size, height: size }}
    >
      <span
        className="rounded-full"
        style={{
          width: size * 0.56,
          height: size * 0.56,
          background: "radial-gradient(circle at 35% 35%, #b9a8ff, #5b3cf2 60%, #2a1a8a)",
          boxShadow: "0 0 0 1.5px rgb(255 255 255 / 0.85)",
        }}
      />
    </span>
  );
}

export function AgentLabel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={clsx("flex items-center gap-2.5", className)}>
      <AgentOrb />
      <span className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-brand">{children}</span>
    </div>
  );
}

/* ---------- Shipment semantics ---------- */

type StatusInput = {
  status: string;
  risk_level: string;
  delay_minutes: number;
  status_note?: string;
};

export function shipmentState(s: StatusInput): { label: string; tone: Tone; icon: ReactNode } {
  const active = !["delivered", "cancelled", "draft"].includes(s.status);
  if (s.status === "failed")
    return { label: `Failed${s.status_note ? ` · ${s.status_note.toLowerCase()}` : ""}`, tone: "bad", icon: <XCircle size={14} /> };
  if (active && s.delay_minutes > 0)
    return { label: `Delayed · ${s.delay_minutes} min`, tone: "bad", icon: <Clock3 size={14} /> };
  if (active && s.risk_level !== "low" && s.status !== "booked")
    return { label: "At Risk", tone: "warn", icon: <AlertTriangle size={14} /> };
  switch (s.status) {
    case "delivered":
      return { label: "Delivered", tone: "ok", icon: <CheckCircle2 size={14} /> };
    case "out_for_delivery":
      return { label: "Out for Delivery", tone: "brand", icon: <Truck size={14} /> };
    case "in_transit":
      return { label: "In Transit", tone: "brand", icon: <Truck size={14} /> };
    case "picked_up":
      return { label: "Picked Up", tone: "brand", icon: <Package size={14} /> };
    case "assigned":
      return { label: "Assigned", tone: "brand", icon: <UserCheck size={14} /> };
    case "booked":
      return { label: "Booked", tone: "neutral", icon: <Package size={14} /> };
    case "cancelled":
      return { label: "Cancelled", tone: "neutral", icon: <XCircle size={14} /> };
    default:
      return { label: "Draft", tone: "neutral", icon: <Package size={14} /> };
  }
}

export function StatusPill(props: StatusInput) {
  const st = shipmentState(props);
  return (
    <Pill tone={st.tone} icon={st.icon}>
      {st.label}
    </Pill>
  );
}

export function RiskMeter({ level }: { level: string }) {
  const n = level === "high" ? 3 : level === "medium" ? 2 : 1;
  const color = level === "high" ? "bg-bad" : level === "medium" ? "bg-[#f59e0b]" : "bg-ok";
  const text = level === "high" ? "text-bad" : level === "medium" ? "text-warn" : "text-ok";
  return (
    <span className={clsx("inline-flex items-center gap-2 text-[12.5px] font-medium", text)}>
      <span className="flex items-end gap-[2px]" aria-hidden>
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className={clsx("w-[3px] rounded-full", i < n ? color : "bg-line-strong")}
            style={{ height: 6 + i * 3 }}
          />
        ))}
      </span>
      {level[0]!.toUpperCase() + level.slice(1)}
    </span>
  );
}

/* ---------- Tabs ---------- */

export function TabLink({
  href,
  active,
  children,
  count,
}: {
  href: string;
  active?: boolean;
  children: ReactNode;
  count?: number | string;
}) {
  return (
    <Link
      href={href}
      className={clsx(
        "relative flex items-center gap-2 pb-3.5 text-[14px] transition-colors",
        active ? "font-medium text-ink" : "text-muted hover:text-ink",
      )}
    >
      {children}
      {count !== undefined && <Count active={active}>{count}</Count>}
      {active && <span className="absolute inset-x-0 -bottom-px h-[2px] rounded-full bg-ink" />}
    </Link>
  );
}

export function Delta({ children, tone = "lime" }: { children: ReactNode; tone?: Tone }) {
  return (
    <span className={clsx("num rounded-full px-2 py-0.5 text-[12px] font-semibold", toneClass[tone])}>
      {children}
    </span>
  );
}
