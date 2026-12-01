"use client";

import clsx from "clsx";
import { Check, ChevronDown, Sparkles } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

export type PlanChoice = {
  id: string;
  href: string;
  title: string;
  detail: string;
  /** A better stop order is waiting (from Optimize or the Route agent). */
  flagged?: boolean;
};

/** The route title in the planner's left panel; with more than one route in the range it opens
 *  a list to switch between them (the reference shows a single route here). */
export function PlanSwitcher({ current, plans }: { current: string; plans: PlanChoice[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const active = plans.find((p) => p.id === current);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const title = active?.title ?? "";
  if (plans.length < 2) return <h2 className="truncate text-[15px] leading-5 font-medium">{title}</h2>;

  return (
    <div ref={box} className="relative min-w-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className="-mx-1 flex max-w-full items-center gap-1 rounded-lg px-1 text-left hover:bg-panel-2"
      >
        <h2 className="truncate text-[15px] leading-5 font-medium">{title}</h2>
        <ChevronDown size={15} className={clsx("shrink-0 text-muted transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <ul role="listbox" aria-label="Routes" className="absolute top-full left-0 z-20 mt-2 max-h-[360px] w-[320px] overflow-y-auto rounded-2xl bg-white p-1.5 shadow-pop">
          {plans.map((p) => (
            <li key={p.id} role="option" aria-selected={p.id === current}>
              <Link
                href={p.href}
                onClick={() => setOpen(false)}
                className={clsx("flex items-center gap-2 rounded-xl px-3 py-2", p.id === current ? "bg-panel" : "hover:bg-panel")}
              >
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate text-[13px] font-medium">{p.title}</span>
                  <span className="block truncate text-[12px] text-muted">{p.detail}</span>
                </span>
                {p.flagged && (
                  <span title="A better stop order is available" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand">
                    <Sparkles size={13} />
                  </span>
                )}
                {p.id === current && <Check size={15} className="shrink-0 text-ink" />}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
