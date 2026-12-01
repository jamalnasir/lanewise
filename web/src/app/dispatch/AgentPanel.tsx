"use client";

import { CheckCircle2, Lock } from "lucide-react";
import { useState } from "react";

import { toast } from "@/components/shell/Toaster";
import { AgentOrb, Pill } from "@/components/ui";
import { autoHandled, dispatchActions } from "@/lib/demo";

export function AgentPanel() {
  const [open, setOpen] = useState(dispatchActions);
  const resolve = (id: string, verb: string) => {
    const a = open.find((x) => x.id === id);
    setOpen((prev) => prev.filter((x) => x.id !== id));
    if (a) toast(`${verb}: ${a.title}`, verb === "Approved" ? "Driver and customer will be updated." : undefined);
  };

  return (
    <aside className="ai-surface flex flex-col rounded-3xl p-5">
      <div className="flex items-center gap-3 px-1">
        <AgentOrb size={36} />
        <div className="flex-1 leading-tight">
          <p className="text-[17px] font-medium">Dispatch Agent</p>
          <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-brand">
            {open.length} action{open.length === 1 ? "" : "s"} need you
          </p>
        </div>
        <span className="flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-[13px] text-muted">
          <Lock size={13} /> Approve first
        </span>
      </div>

      <div className="mt-4 space-y-3">
        {open.map((a, i) => (
          <article key={a.id} className="rounded-2xl bg-white p-4">
            <div className="flex items-center gap-2.5">
              <span className="num flex h-7 w-7 items-center justify-center rounded-lg bg-brand-100 text-[12.5px] font-semibold text-brand">
                {String(i + 1).padStart(2, "0")}
              </span>
              <p className="text-[15px] font-medium">{a.title}</p>
            </div>
            <p className="mt-2 text-[14px] leading-snug text-muted">{a.body}</p>
            <Pill tone="ok" className="mt-3">
              {a.impact}
            </Pill>
            <div className="mt-3.5 flex items-center gap-2">
              <button onClick={() => resolve(a.id, "Approved")} className="h-9 rounded-full bg-ink px-4 text-[13.5px] font-medium text-white hover:bg-ink-2">
                Approve
              </button>
              <button onClick={() => resolve(a.id, "Sent to review")} className="h-9 rounded-full border border-line-strong px-4 text-[13.5px] font-medium hover:bg-panel">
                Review
              </button>
              <button onClick={() => resolve(a.id, "Dismissed")} className="h-9 px-3 text-[13.5px] text-muted hover:text-ink">
                Dismiss
              </button>
            </div>
          </article>
        ))}
        {open.length === 0 && <p className="rounded-2xl bg-white p-5 text-center text-[14px] text-muted">All caught up.</p>}
      </div>

      <div className="mt-4 rounded-2xl bg-white/60 p-4">
        <p className="eyebrow">Auto-handled · no approval needed</p>
        <ul className="mt-3 space-y-2.5">
          {autoHandled.map((h) => (
            <li key={h.text} className="flex gap-2.5 text-[14px]">
              <CheckCircle2 size={17} className="mt-0.5 shrink-0 text-ok" />
              <span className="flex-1">{h.text}</span>
              <span className="num text-muted">{h.at}</span>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
