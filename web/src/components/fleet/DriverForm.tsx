"use client";

import { X } from "lucide-react";
import { useEffect, type ReactNode } from "react";

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-label={title}>
      <button className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <div className={`relative max-h-[calc(100dvh-2rem)] w-full ${wide ? "max-w-[760px]" : "max-w-[560px]"} overflow-y-auto rounded-[28px] bg-white p-7 text-ink shadow-pop`}>
        <div className="mb-4 flex items-start justify-between gap-4">
          <h2 className="text-[20px] font-medium tracking-[-0.02em]">{title}</h2>
          <button type="button" onClick={onClose} className="rounded-full p-2 hover:bg-panel" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={className ?? "block"}>
      <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{label}</span>
      {children}
    </label>
  );
}
