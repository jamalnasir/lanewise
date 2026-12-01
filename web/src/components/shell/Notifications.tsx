"use client";

import clsx from "clsx";
import { Bell, Building2, Check, Send, Settings, Wrench, X } from "lucide-react";
import { useEffect, useState } from "react";

import { AgentOrb } from "@/components/ui";
import { notifications as seed, type Notice } from "@/lib/demo";

import { toast } from "./Toaster";

const tabs = ["All", "Approvals", "Mentions", "System"] as const;

function KindIcon({ kind }: { kind: Notice["kind"] }) {
  if (kind === "ai") return <AgentOrb size={40} />;
  const map = {
    dispatch: { icon: <Send size={18} />, cls: "bg-ink text-white" },
    customer: { icon: <Building2 size={18} />, cls: "bg-[#16a34a] text-white" },
    fleet: { icon: <Wrench size={18} />, cls: "bg-[#f59e0b] text-white" },
  } as const;
  const m = map[kind];
  return <span className={clsx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl", m.cls)}>{m.icon}</span>;
}

export function NotificationsButton() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(seed);
  const [tab, setTab] = useState<(typeof tabs)[number]>("All");

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const unread = items.filter((n) => n.unread).length;
  const approvals = items.filter((n) => n.needsApproval);
  const shown = tab === "Approvals" ? approvals : tab === "All" ? items : [];
  const needs = shown.filter((n) => n.needsApproval);
  const earlier = shown.filter((n) => !n.needsApproval);

  const resolve = (id: string, approved: boolean) => {
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, needsApproval: false, unread: false } : n)));
    toast(approved ? "Approved" : "Sent for review", approved ? "The agent will carry this out now." : "Opened in the review queue.");
  };

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="relative flex h-11 w-11 items-center justify-center rounded-full border border-line-strong bg-white text-ink hover:bg-panel"
        aria-label={`Notifications, ${unread} unread`}
      >
        <Bell size={19} fill="currentColor" />
        {unread > 0 && (
          <span className="num absolute -top-1.5 -right-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-bad px-1 text-[11px] font-semibold text-white ring-2 ring-white">
            {unread}
          </span>
        )}
      </button>

      {open && (
        <div className="fixed inset-0 z-50" role="dialog" aria-modal aria-label="Notifications">
          <button className="absolute inset-0 bg-ink/10 backdrop-blur-[1px]" aria-label="Close notifications" onClick={() => setOpen(false)} />
          <aside className="absolute top-3 right-3 bottom-3 flex w-[480px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-[28px] bg-white shadow-pop animate-[panel-in_.22s_ease-out]">
            <header className="flex items-start justify-between px-7 pt-7">
              <div>
                <h2 className="text-[26px] font-medium tracking-[-0.02em]">Notifications</h2>
                <p className="mt-0.5 text-[14px] text-muted">
                  {unread} unread · {approvals.length} need your approval
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1 text-[14px]">
                <button
                  className="rounded-full px-3 py-2 whitespace-nowrap text-ink-2 hover:bg-panel"
                  onClick={() => setItems((p) => p.map((n) => ({ ...n, unread: false })))}
                >
                  Mark all read
                </button>
                <button className="rounded-full p-2 text-ink-2 hover:bg-panel" aria-label="Notification settings">
                  <Settings size={18} />
                </button>
                <button className="rounded-full p-2 text-ink-2 hover:bg-panel" aria-label="Close" onClick={() => setOpen(false)}>
                  <X size={20} />
                </button>
              </div>
            </header>

            <div className="mx-7 mt-5 grid grid-cols-4 rounded-full bg-panel p-1 text-[14px]">
              {tabs.map((t) => (
                <button
                  key={t}
                  onClick={() => setTab(t)}
                  className={clsx("rounded-full py-2", tab === t ? "bg-white font-medium shadow-card" : "text-muted hover:text-ink")}
                >
                  {t}
                  {t === "Approvals" && ` · ${approvals.length}`}
                </button>
              ))}
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto px-5 pt-5 pb-6">
              {needs.length > 0 && <p className="eyebrow px-2">Needs you</p>}
              {needs.map((n) => (
                <article key={n.id} className="rounded-2xl ai-surface p-4">
                  <div className="flex gap-3.5">
                    <KindIcon kind={n.kind} />
                    <div className="flex-1">
                      <div className="flex items-center justify-between text-[13.5px] text-muted">
                        <span className="font-medium text-ink-2">{n.source}</span>
                        <span className="flex items-center gap-2">
                          {n.at}
                          {n.unread && <span className="h-2 w-2 rounded-full bg-brand" />}
                        </span>
                      </div>
                      <p className="mt-1 text-[15px] leading-snug text-ink">{n.text}</p>
                      <div className="mt-3.5 flex gap-2">
                        <button onClick={() => resolve(n.id, true)} className="inline-flex h-10 items-center gap-2 rounded-full bg-ink px-5 text-[14px] font-medium text-white hover:bg-ink-2">
                          <Check size={16} strokeWidth={2.6} /> Approve
                        </button>
                        <button onClick={() => resolve(n.id, false)} className="h-10 rounded-full border border-line-strong bg-white px-5 text-[14px] font-medium hover:bg-panel">
                          Review
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              ))}
              {earlier.length > 0 && <p className="eyebrow px-2 pt-3">Earlier today</p>}
              {earlier.map((n) => (
                <article key={n.id} className="flex gap-3.5 rounded-2xl bg-panel p-4">
                  <KindIcon kind={n.kind} />
                  <div className="flex-1">
                    <div className="flex items-center justify-between text-[13.5px] text-muted">
                      <span className="font-medium text-ink-2">{n.source}</span>
                      <span className="num">{n.at}</span>
                    </div>
                    <p className="mt-1 text-[15px] leading-snug">{n.text}</p>
                  </div>
                </article>
              ))}
              {shown.length === 0 && <p className="px-2 pt-6 text-center text-[14px] text-muted">Nothing here yet.</p>}
            </div>
          </aside>
          <style>{`@keyframes panel-in{from{opacity:0;transform:translateX(16px)}to{opacity:1;transform:none}}`}</style>
        </div>
      )}
    </>
  );
}
