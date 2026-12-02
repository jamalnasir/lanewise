"use client";

import clsx from "clsx";
import { Check, Copy, ExternalLink, Link2, Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** Header button: a small popover with the selected load's public ETA link. */
export function ShareEtaLink({ number, route, url }: { number?: string; route?: string; url?: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Clipboard blocked (insecure origin): select the text so it can be copied by hand.
      document.getElementById("eta-link")?.focus();
      (document.getElementById("eta-link") as HTMLInputElement | null)?.select();
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const disabled = !number;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={disabled ? "Select a load to share its ETA" : `Share the ETA of ${number}`}
        className="flex h-10 items-center gap-2 rounded-full border border-line-strong bg-white px-4 text-[12px] font-medium whitespace-nowrap hover:bg-panel disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Send size={14} /> Share ETA link
      </button>
      {open && number && (
        <div
          role="dialog"
          aria-label={`Share ETA link for ${number}`}
          className="absolute top-12 right-0 z-50 flex w-[360px] flex-col gap-3 rounded-[20px] bg-white p-4 shadow-[0_12px_32px_-8px_rgba(10,15,31,0.18),0_2px_6px_rgba(10,15,31,0.06)] ring-1 ring-black/[0.04]"
        >
          <div className="flex flex-col gap-0.5">
            <p className="text-[15px] leading-5 font-medium">Share ETA link</p>
            <p className="truncate text-[12px] leading-4 text-muted">
              <span className="num">{number}</span>
              {route ? ` · ${route}` : ""}
            </p>
          </div>
          {url ? (
            <>
              <div className="flex h-10 items-center gap-2 rounded-xl bg-panel pr-1 pl-3">
                <Link2 size={14} className="shrink-0 text-muted" />
                <input
                  id="eta-link"
                  readOnly
                  value={url}
                  onFocus={(e) => e.currentTarget.select()}
                  aria-label="Public ETA link"
                  className="num min-w-0 flex-1 bg-transparent font-mono text-[12px] text-ink-2 outline-none"
                />
                <button
                  type="button"
                  onClick={copy}
                  className={clsx(
                    "flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium",
                    copied ? "bg-ok/10 text-ok" : "bg-white shadow-card hover:bg-panel-2",
                  )}
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
              <p className="text-[12px] leading-4 text-muted">
                Anyone with the link sees the ETA, status and city-level progress; no prices or contacts.
              </p>
              <a href={url} target="_blank" rel="noreferrer" className="flex w-fit items-center gap-1.5 text-[12px] font-medium text-brand-600 hover:underline">
                Open the public page <ExternalLink size={12} />
              </a>
            </>
          ) : (
            <p className="text-[12px] leading-4 text-muted">This load has no public link (drafts and cancelled loads can&apos;t be shared).</p>
          )}
        </div>
      )}
    </div>
  );
}
