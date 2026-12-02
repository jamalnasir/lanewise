"use client";

import clsx from "clsx";
import { X } from "lucide-react";
import { useEffect, type ReactNode } from "react";

/** The reference's modal: a small badge, a 28px title with a one-line description, a scrolling body
 *  and a footer bar with a note on the left and the actions on the right. Used by Import customers
 *  and Communication's New message. */
export function SheetDialog({
  title,
  description,
  badge,
  width = 600,
  onClose,
  footerNote,
  footer,
  children,
}: {
  title: string;
  description?: ReactNode;
  badge?: ReactNode;
  width?: number;
  onClose: () => void;
  footerNote?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal aria-label={title}>
      <button className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <div
        className="relative flex max-h-[calc(100dvh-2rem)] w-full flex-col overflow-hidden rounded-3xl bg-white shadow-pop"
        style={{ maxWidth: width }}
      >
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-6 pb-5">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              {badge}
              <h2 className={clsx("text-[28px] leading-[34px] font-normal tracking-[-0.02em]", badge && "mt-2")}>{title}</h2>
              {description && <p className="mt-2 text-[14px] leading-5 text-ink-2">{description}</p>}
            </div>
            <button type="button" onClick={onClose} className="-mt-1 -mr-1 rounded-full p-2 text-ink hover:bg-panel" aria-label="Close">
              <X size={18} />
            </button>
          </div>
          <div className="mt-5">{children}</div>
        </div>
        {(footer || footerNote) && (
          <div className="flex shrink-0 items-center gap-3 border-t border-line px-6 py-4">
            <div className="min-w-0 flex-1 text-[12px] text-muted">{footerNote}</div>
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

/** The small purple badge above a dialog title. */
export function DialogBadge({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 py-0.5 pr-2.5 pl-1 text-[12px] font-medium text-brand">
      {icon}
      {children}
    </span>
  );
}
