"use client";

import clsx from "clsx";
import { Bell, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";

import { SuggestionCard } from "@/components/agents/SuggestionCard";
import type { Suggestion } from "@/lib/api";

import { openSuggestionsAction } from "@/app/(app)/agents/actions";

const tabs = ["All", "Approvals", "Updates"] as const;

/** The agents' open suggestions: approvals (actions) and updates (briefings, reminders). */
export function NotificationsButton() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Suggestion[] | null>(null);
  const [tab, setTab] = useState<(typeof tabs)[number]>("All");
  const [loading, start] = useTransition();

  const show = () => {
    setOpen(true);
    start(async () => setItems(await openSuggestionsAction()));
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const all = items ?? [];
  const approvals = all.filter((n) => n.action && "type" in n.action);
  const updates = all.filter((n) => !(n.action && "type" in n.action));
  const shown = tab === "Approvals" ? approvals : tab === "Updates" ? updates : all;
  const done = (id: string) => setItems((prev) => (prev ?? []).filter((n) => n.id !== id));

  return (
    <>
      <button
        onClick={show}
        className="relative flex h-11 w-11 items-center justify-center rounded-full border border-line-strong bg-white text-ink hover:bg-panel"
        aria-label="Notifications"
      >
        <Bell size={19} fill="currentColor" />
      </button>

      {open && (
        <div className="fixed inset-0 z-50" role="dialog" aria-modal aria-label="Notifications">
          <button className="absolute inset-0 bg-ink/10 backdrop-blur-[1px]" aria-label="Close notifications" onClick={() => setOpen(false)} />
          <aside className="absolute top-3 right-3 bottom-3 flex w-[480px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-[28px] bg-white shadow-pop animate-[panel-in_.22s_ease-out]">
            <header className="flex items-start justify-between px-7 pt-7">
              <div>
                <h2 className="text-[26px] font-medium tracking-[-0.02em]">Notifications</h2>
                <p className="mt-0.5 text-[14px] text-muted">What the AI agents suggest right now</p>
              </div>
              <button className="rounded-full p-2 text-ink-2 hover:bg-panel" aria-label="Close" onClick={() => setOpen(false)}>
                <X size={20} />
              </button>
            </header>

            <div className="mx-7 mt-5 grid grid-cols-3 rounded-full bg-panel p-1 text-[14px]">
              {tabs.map((t) => (
                <button
                  key={t}
                  onClick={() => setTab(t)}
                  className={clsx("rounded-full py-2", tab === t ? "bg-white font-medium shadow-card" : "text-muted hover:text-ink")}
                >
                  {t}
                  {t === "Approvals" && items && ` · ${approvals.length}`}
                </button>
              ))}
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto bg-white px-5 pt-5 pb-6">
              {items === null || (loading && all.length === 0) ? (
                <p className="px-2 pt-6 text-center text-[14px] text-muted">Loading…</p>
              ) : (
                shown.map((s) => (
                  <div key={s.id} className="rounded-2xl bg-panel p-1">
                    <SuggestionCard s={s} canAct compact onDone={done} />
                  </div>
                ))
              )}
              {items !== null && !loading && shown.length === 0 && <p className="px-2 pt-6 text-center text-[14px] text-muted">Nothing needs you right now.</p>}
            </div>
            <footer className="border-t border-line px-7 py-4 text-[14px]">
              <Link href="/agents" onClick={() => setOpen(false)} className="font-medium text-brand hover:underline">
                Open AI agents
              </Link>
            </footer>
          </aside>
          <style>{`@keyframes panel-in{from{opacity:0;transform:translateX(16px)}to{opacity:1;transform:none}}`}</style>
        </div>
      )}
    </>
  );
}
