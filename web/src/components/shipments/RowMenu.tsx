"use client";

import { MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { toast } from "@/components/shell/Toaster";

export type RowMenuItem = { label: string; href: string } | { label: string; copy: string };

/**
 * The "⋯" menu at the end of a table row. The menu is fixed-positioned so the table's
 * horizontal scroller never clips it.
 */
export function RowMenu({ label, items }: { label: string; items: RowMenuItem[] }) {
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);

  useEffect(() => {
    if (!pos) return;
    const close = (e: Event) => {
      if (e.type === "keydown" && (e as KeyboardEvent).key !== "Escape") return;
      if (e.type === "pointerdown" && (menu.current?.contains(e.target as Node) || btn.current?.contains(e.target as Node))) return;
      setPos(null);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [pos]);

  const toggle = () => {
    if (pos) return setPos(null);
    const r = btn.current!.getBoundingClientRect();
    const height = items.length * 36 + 12;
    const below = r.bottom + 4 + height < window.innerHeight;
    setPos({ top: below ? r.bottom + 4 : r.top - 4 - height, right: window.innerWidth - r.right });
  };

  return (
    <>
      <button
        ref={btn}
        type="button"
        onClick={toggle}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={!!pos}
        className="flex h-7 w-7 items-center justify-center rounded-full text-muted hover:bg-panel hover:text-ink aria-expanded:bg-panel aria-expanded:text-ink"
      >
        <MoreHorizontal size={16} />
      </button>
      {pos && (
        <div ref={menu} role="menu" style={{ top: pos.top, right: pos.right }} className="fixed z-40 min-w-[180px] rounded-2xl text-left border border-line bg-white p-1.5 text-[13px] shadow-pop">
          {items.map((it) =>
            "href" in it ? (
              <Link key={it.label} role="menuitem" href={it.href} onClick={() => setPos(null)} className="block rounded-xl px-3 py-2 hover:bg-panel">
                {it.label}
              </Link>
            ) : (
              <button
                key={it.label}
                role="menuitem"
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(it.copy).then(
                    () => toast(`Copied ${it.copy}`),
                    () => toast("Couldn't copy"),
                  );
                  setPos(null);
                }}
                className="block w-full rounded-xl px-3 py-2 text-left hover:bg-panel"
              >
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </>
  );
}
