"use client";

import { MoreHorizontal } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

export type MenuItem = { label: string; icon: ReactNode; onSelect?: () => void; href?: string; disabled?: boolean };

/** The "…" menu in the route panel's header. */
export function MoreMenu({ items, label = "More actions" }: { items: MenuItem[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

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

  if (items.length === 0) return null;
  const row = "flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] hover:bg-panel disabled:opacity-50";
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="menu"
        className="flex h-8 w-8 items-center justify-center rounded-full text-ink-2 hover:bg-panel-2"
      >
        <MoreHorizontal size={18} />
      </button>
      {open && (
        <div role="menu" className="absolute top-full right-0 z-20 mt-1 w-[220px] rounded-2xl bg-white p-1.5 shadow-pop">
          {items.map((it) =>
            it.href ? (
              <a key={it.label} role="menuitem" href={it.href} onClick={() => setOpen(false)} className={row}>
                <span className="text-muted">{it.icon}</span>
                {it.label}
              </a>
            ) : (
              <button
                key={it.label}
                role="menuitem"
                type="button"
                disabled={it.disabled}
                onClick={() => {
                  setOpen(false);
                  it.onSelect?.();
                }}
                className={row}
              >
                <span className="text-muted">{it.icon}</span>
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
