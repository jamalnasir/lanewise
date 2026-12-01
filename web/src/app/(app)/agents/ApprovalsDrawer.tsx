"use client";

import { Lock, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { AgentIcon } from "@/components/agents/SuggestionCard";
import { DismissButton } from "@/components/agents/DismissButton";
import { toast } from "@/components/shell/Toaster";
import { useTimeZone } from "@/components/TimeZone";
import { Pill } from "@/components/ui";
import type { Suggestion } from "@/lib/api";
import { APPROVE_LABEL } from "@/lib/agents";
import { timeAgo } from "@/lib/format";

import { approveAllAction, approveSuggestionAction } from "./actions";

/** Open suggestions that need a decision, newest first, at /agents?drawer=approvals. */
export function ApprovalsDrawer({ items, askReason, canAct, closeHref }: { items: Suggestion[]; askReason: boolean; canAct: boolean; closeHref: string }) {
  const router = useRouter();
  const tz = useTimeZone();
  const [done, setDone] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const shown = items.filter((s) => !done.includes(s.id));
  const finish = (id: string) => setDone((d) => [...d, id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && router.push(closeHref, { scroll: false });
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, closeHref]);

  const approve = (s: Suggestion) =>
    start(async () => {
      const r = await approveSuggestionAction(s.id);
      if (r.ok) {
        toast(r.message);
        finish(s.id);
      } else toast("Couldn't approve it", r.error);
    });

  const approveAll = () =>
    start(async () => {
      const ids = shown.map((s) => s.id);
      const r = await approveAllAction(ids);
      setConfirming(false);
      if (r.ok) {
        toast(r.message);
        setDone((d) => [...d, ...ids]);
        router.refresh();
      } else toast("Couldn't approve them", r.error);
    });

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal aria-label="Approvals">
      <Link href={closeHref} scroll={false} className="absolute inset-0 bg-ink/10 backdrop-blur-[1px]" aria-label="Close approvals" />
      <aside className="absolute top-3 right-3 bottom-3 flex w-[520px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-[28px] bg-white shadow-pop">
        <header className="flex items-start justify-between gap-4 px-7 pt-7">
          <div>
            <p className="eyebrow">Awaiting you</p>
            <h2 className="mt-1 text-[22px] font-light tracking-[-0.02em]">
              {shown.length} decision{shown.length === 1 ? "" : "s"}
            </h2>
          </div>
          <Link href={closeHref} scroll={false} className="rounded-full p-2 text-ink-2 hover:bg-panel" aria-label="Close">
            <X size={20} />
          </Link>
        </header>

        {canAct && shown.length > 1 && (
          <div className="mx-7 mt-4 flex flex-wrap items-center gap-2 rounded-2xl bg-panel px-4 py-3 text-[13px]">
            {confirming ? (
              <>
                <span className="flex-1">Approve all {shown.length}? Each action is carried out as written.</span>
                <button disabled={pending} onClick={approveAll} className="h-9 rounded-full bg-ink px-4 text-[12px] font-medium text-white disabled:opacity-50">
                  {pending ? "Approving…" : "Yes, approve all"}
                </button>
                <button onClick={() => setConfirming(false)} className="h-9 px-2 text-[12px] text-muted hover:text-ink">
                  Cancel
                </button>
              </>
            ) : (
              <>
                <span className="flex-1 text-muted">Reviewed them all?</span>
                <button onClick={() => setConfirming(true)} className="h-9 rounded-full border border-line-strong bg-white px-4 text-[12px] font-medium hover:bg-panel">
                  Approve all
                </button>
              </>
            )}
          </div>
        )}

        <ol className="flex-1 space-y-3 overflow-y-auto px-5 pt-4 pb-6">
          {shown.map((s, i) => (
            <li key={s.id} className="rounded-2xl bg-panel p-4">
              <div className="flex gap-3">
                <span className="num flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white text-[12px] font-medium">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] leading-snug font-medium">{s.title}</p>
                  <p className="mt-1 line-clamp-3 text-[13px] leading-snug whitespace-pre-line text-muted">{s.body}</p>
                  <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted">
                    <AgentIcon agent={s.agent} size={18} />
                    <span>
                      From the {s.agent_label} · {timeAgo(s.created_at, tz)}
                    </span>
                    {s.waiting_for && <span>· Waiting for {s.waiting_for}</span>}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {s.impact && <Pill tone="ok">{s.impact}</Pill>}
                    <span className="flex-1" />
                    {canAct && (
                      <button
                        disabled={pending}
                        onClick={() => approve(s)}
                        className="h-9 rounded-full bg-ink px-4 text-[12px] font-medium text-white hover:bg-ink-2 disabled:opacity-50"
                      >
                        {APPROVE_LABEL[s.kind] ?? "Approve"}
                      </button>
                    )}
                    {s.href && (
                      <Link href={s.href} className="flex h-9 items-center rounded-full border border-line-strong bg-white px-4 text-[12px] font-medium hover:bg-panel">
                        Review
                      </Link>
                    )}
                    {canAct && <DismissButton id={s.id} askReason={askReason} onDone={finish} />}
                  </div>
                </div>
              </div>
            </li>
          ))}
          {shown.length === 0 && <p className="px-2 pt-8 text-center text-[13px] text-muted">Nothing is waiting for a decision.</p>}
        </ol>

        <footer className="flex items-center gap-2 border-t border-line px-7 py-4 text-[12px] text-muted">
          <Lock size={13} /> Every decision is logged with your name
          <Link href="/agents/activity" className="ml-auto font-medium text-brand hover:underline">
            Activity log
          </Link>
        </footer>
      </aside>
    </div>
  );
}
