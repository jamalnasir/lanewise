"use client";

import { Check } from "lucide-react";
import { useEffect, useState } from "react";

type Toast = { id: number; title: string; detail?: string };

const EVENT = "app:toast";

/** Show a toast from any client component. */
export function toast(title: string, detail?: string) {
  window.dispatchEvent(new CustomEvent<Omit<Toast, "id">>(EVENT, { detail: { title, detail } }));
}

export function Toaster() {
  const [items, setItems] = useState<Toast[]>([]);

  useEffect(() => {
    const onToast = (e: Event) => {
      const { title, detail } = (e as CustomEvent<Omit<Toast, "id">>).detail;
      const id = Date.now() + Math.random();
      setItems((prev) => [...prev, { id, title, detail }]);
      setTimeout(() => setItems((prev) => prev.filter((t) => t.id !== id)), 4200);
    };
    window.addEventListener(EVENT, onToast);
    return () => window.removeEventListener(EVENT, onToast);
  }, []);

  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-8 z-[60] flex flex-col items-center gap-2">
      {items.map((t) => (
        <div
          key={t.id}
          className="pointer-events-auto flex min-w-[360px] items-center gap-3.5 rounded-2xl bg-ink px-4 py-3.5 text-white shadow-pop animate-[toast-in_.25s_ease-out]"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-lime text-lime-ink">
            <Check size={17} strokeWidth={2.8} />
          </span>
          <div>
            <p className="text-[14.5px] font-medium">{t.title}</p>
            {t.detail && <p className="text-[13px] text-white/60">{t.detail}</p>}
          </div>
        </div>
      ))}
      <style>{`@keyframes toast-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}`}</style>
    </div>
  );
}
