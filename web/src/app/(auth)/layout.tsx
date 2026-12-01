import { Check, Database, Route, Sparkles } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";

import { LanewiseGlyph } from "@/components/brand/Logo";
import { AgentOrb } from "@/components/ui";

const points = [
  { icon: Route, title: "Every carrier, one booking", text: "Rate shop, book and track in one place." },
  { icon: Sparkles, title: "Agents watch every load", text: "Delays are flagged early; you approve the fix." },
  { icon: Database, title: "Your own database", text: "Each company's data lives in a separate database." },
];

function Showcase() {
  return (
    <aside className="relative m-3 hidden overflow-hidden rounded-[30px] bg-ink p-12 text-white lg:flex lg:flex-col">
      {/* Oversized route glyph as a quiet background texture */}
      <div className="pointer-events-none absolute -right-24 -bottom-16 text-white/[0.045]">
        <LanewiseGlyph size={720} color="currentColor" />
      </div>

      <p className="eyebrow text-white/50">Shipping & logistics, run by your team and its agents</p>
      <h2 className="mt-4 max-w-[520px] text-[46px] leading-[1.05] font-normal tracking-[-0.035em]">
        Every lane, handled before it&apos;s late.
      </h2>

      {/* Product preview card */}
      <div className="relative mt-12 max-w-[460px] rounded-3xl bg-white p-5 text-ink shadow-pop">
        <div className="flex items-center justify-between">
          <span className="font-mono text-[13.5px] font-medium">SL-49184</span>
          <span className="rounded-full bg-warn-bg px-2.5 py-1 text-[12px] font-medium text-warn">At Risk</span>
        </div>
        <p className="mt-2 text-[20px] tracking-[-0.01em]">Oakland → San Jose</p>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-panel p-3">
            <p className="text-[12px] text-muted">I-880 S · current</p>
            <p className="num text-[22px]">3:49 PM</p>
          </div>
          <div className="rounded-xl bg-brand-50 p-3">
            <p className="text-[12px] text-brand">I-680 · proposed</p>
            <p className="num text-[22px] text-brand">3:18 PM</p>
          </div>
        </div>
        <div className="mt-4 flex items-center gap-2.5">
          <AgentOrb size={24} />
          <span className="flex-1 text-[13.5px] text-ink-2">Route Agent: detour keeps it inside the window</span>
          <span className="flex items-center gap-1 rounded-full bg-ink px-3 py-1.5 text-[12.5px] font-medium text-white">
            <Check size={13} /> Approve
          </span>
        </div>
      </div>

      <ul className="relative mt-auto grid grid-cols-3 gap-6 pt-12">
        {points.map(({ icon: Icon, title, text }) => (
          <li key={title}>
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10">
              <Icon size={17} />
            </span>
            <p className="mt-3 text-[14.5px] font-medium">{title}</p>
            <p className="mt-1 text-[13px] leading-snug text-white/55">{text}</p>
          </li>
        ))}
      </ul>
    </aside>
  );
}

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh grid-cols-1 bg-rail lg:grid-cols-[minmax(480px,1fr)_1.15fr]">
      <div className="m-3 flex flex-col rounded-[30px] bg-white px-8 py-8 shadow-card sm:px-14">
        <Link href="/login" aria-label="Lanewise" className="w-fit">
          <Image src="/brand/lanewise-logo.svg" alt="Lanewise" width={150} height={30} priority />
        </Link>
        <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-10">{children}</div>
        <p className="text-center text-[12.5px] text-faint">
          © {new Date().getFullYear()} Lanewise · <Link href="#" className="hover:text-muted">Terms</Link> ·{" "}
          <Link href="#" className="hover:text-muted">Privacy</Link>
        </p>
      </div>
      <Showcase />
    </div>
  );
}
