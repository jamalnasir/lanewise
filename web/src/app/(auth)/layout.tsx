import { Check, Database, Route, Sparkles } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";

import { AgentOrb } from "@/components/ui";

const points = [
  { icon: Route, title: "Every carrier, one booking", text: "Rate shop, book and track in one place." },
  { icon: Sparkles, title: "Agents watch every load", text: "Delays are flagged early; you approve the fix." },
  { icon: Database, title: "Your own database", text: "Each company's data lives in a separate database." },
];

function Showcase() {
  return (
    <aside className="relative hidden border-l border-line bg-panel p-12 lg:flex lg:flex-col">
      <p className="eyebrow">Shipping & logistics, run by your team and its agents</p>
      <h2 className="mt-3 max-w-[520px] text-[32px] leading-[1.15] font-semibold tracking-[-0.02em]">
        Every lane, handled before it&apos;s late.
      </h2>

      {/* Product preview card */}
      <div className="relative mt-10 max-w-[460px] rounded-xl border border-line bg-white p-5 text-ink shadow-card">
        <div className="flex items-center justify-between">
          <span className="font-mono text-[12.5px] font-medium">SL-49184</span>
          <span className="rounded-md bg-warn-bg px-2 py-0.5 text-[12px] font-medium text-warn">At risk</span>
        </div>
        <p className="mt-2 text-[17px] font-medium">Oakland → San Jose</p>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-panel p-3">
            <p className="text-[11.5px] text-muted">I-880 S · current</p>
            <p className="num text-[20px]">3:49 PM</p>
          </div>
          <div className="rounded-xl bg-brand-50 p-3">
            <p className="text-[11.5px] text-brand">I-680 · proposed</p>
            <p className="num text-[20px] text-brand">3:18 PM</p>
          </div>
        </div>
        <div className="mt-4 flex items-center gap-2.5">
          <AgentOrb size={24} />
          <span className="flex-1 text-[12.5px] text-ink-2">Route Agent: detour keeps it inside the window</span>
          <span className="flex items-center gap-1 rounded-lg bg-brand px-3 py-1.5 text-[12px] font-medium text-white">
            <Check size={13} /> Approve
          </span>
        </div>
      </div>

      <ul className="relative mt-auto grid grid-cols-3 gap-6 pt-12">
        {points.map(({ icon: Icon, title, text }) => (
          <li key={title}>
            <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-white text-brand">
              <Icon size={17} />
            </span>
            <p className="mt-3 text-[13px] font-medium">{title}</p>
            <p className="mt-1 text-[12px] leading-snug text-muted">{text}</p>
          </li>
        ))}
      </ul>
    </aside>
  );
}

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh grid-cols-1 bg-white lg:grid-cols-[minmax(480px,1fr)_1.15fr]">
      <div className="flex flex-col bg-white px-8 py-8 sm:px-14">
        <Link href="/login" aria-label="Lanewise" className="w-fit">
          <Image src="/brand/lanewise-logo.svg" alt="Lanewise" width={150} height={30} priority />
        </Link>
        <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-10">{children}</div>
        <p className="text-center text-[12px] text-faint">
          © {new Date().getFullYear()} Lanewise
        </p>
      </div>
      <Showcase />
    </div>
  );
}
