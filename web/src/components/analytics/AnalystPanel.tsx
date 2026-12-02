"use client";

import clsx from "clsx";
import { ArrowUp, FileText, Info } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";

import { toast } from "@/components/shell/Toaster";
import { AgentOrb, Avatar } from "@/components/ui";
import type { AnalystInsight, Suggestion } from "@/lib/api";
import { APPROVE_LABEL } from "@/lib/agents";

import { askAnalystAction } from "@/app/(app)/analytics/actions";
import { approveSuggestionAction, runAgentsAction } from "@/app/(app)/agents/actions";

const BAR = ["bg-ink", "bg-brand", "bg-faint", "bg-line-strong"];

/** The Operations analyst beside the charts: a question, its answer from the delivery data, what
 *  the late loads have in common, the agents' open recommendations, and a follow-up box. */
export function AnalystPanel({
  insight: initial,
  actions,
  days,
  me,
  canAct,
}: {
  insight: AnalystInsight;
  actions: Suggestion[];
  days: number;
  me: string;
  canAct: boolean;
}) {
  const [insight, setInsight] = useState(initial);
  const [question, setQuestion] = useState("");
  const [asking, startAsk] = useTransition();
  const [busy, startBusy] = useTransition();
  const [done, setDone] = useState<string[]>([]);

  const ask = () => {
    const q = question.trim();
    if (q.length < 3) return;
    startAsk(async () => {
      const r = await askAnalystAction(q, days);
      if (!r.ok) return toast("The analyst couldn't answer", r.error);
      setInsight(r.data);
      setQuestion("");
    });
  };
  const approve = (s: Suggestion) =>
    startBusy(async () => {
      const r = await approveSuggestionAction(s.id);
      toast(r.ok ? r.message : "Couldn't do that", r.ok ? undefined : r.error);
      if (r.ok) setDone((d) => [...d, s.id]);
    });
  const report = () =>
    startBusy(async () => {
      const r = await runAgentsAction("briefing");
      toast(r.ok ? "Operations report requested" : "Couldn't run the analyst", r.ok ? r.message : r.error);
    });

  const open = actions.filter((s) => !done.includes(s.id)).slice(0, 2);

  return (
    <section className="flex h-full min-w-0 flex-col gap-4 rounded-3xl bg-brand-50 p-5">
      <header className="flex items-center gap-3">
        <AgentOrb size={30} />
        <div className="min-w-0">
          <h2 className="text-[15px] leading-5 font-medium">Operations analyst</h2>
          <p className="text-[11px] font-medium tracking-[0.055em] text-brand uppercase">Ask anything about your network</p>
        </div>
      </header>

      <div className="flex items-start justify-end gap-2">
        <p className="max-w-[85%] rounded-2xl rounded-tr-md bg-ink px-3.5 py-2 text-[13px] font-medium text-white">{insight.question}</p>
        <Avatar name={me} size={26} />
      </div>

      <article className={clsx("rounded-2xl bg-white p-4 transition-opacity", asking && "opacity-50")}>
        <p className="text-[13px] leading-5 whitespace-pre-line">{insight.answer}</p>
        {insight.contributors.length > 0 && (
          <>
            <p className="eyebrow mt-4 mb-2">Contributors · {insight.contributors_label}</p>
            <ul className="space-y-2.5">
              {insight.contributors.map((c, i) => (
                <li key={c.label}>
                  <div className="flex items-baseline justify-between gap-3 text-[12px]">
                    <span className="truncate">{c.label}</span>
                    <span className="num shrink-0 font-medium">
                      {Math.round(c.share * 100)}% <span className="font-normal text-muted">· {c.count}</span>
                    </span>
                  </div>
                  <span className="mt-1 block h-1 overflow-hidden rounded-full bg-[#ebebe8]">
                    <span className={clsx("block h-full rounded-full", BAR[i] ?? "bg-line-strong")} style={{ width: `${c.share * 100}%` }} />
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="mt-3 flex items-center gap-1.5 text-[11px] text-muted">
          <Info size={12} /> {insight.basis}
          {insight.engine === "llm" ? ` · written by ${insight.model || "your LLM"}` : " · from the figures"}
        </p>
        {insight.note && <p className="mt-1 text-[11px] text-muted">{insight.note}</p>}
      </article>

      <div>
        <p className="eyebrow mb-2">Recommended actions</p>
        <ul className="space-y-2">
          {open.map((s) => (
            <li key={s.id} className="flex items-center gap-3 rounded-2xl bg-white p-3">
              <div className="min-w-0 flex-1">
                <p className="text-[13px] leading-[18px] font-medium">{s.title}</p>
                <p className="truncate text-[12px] text-muted">{s.impact || s.agent_label}</p>
              </div>
              {canAct ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => approve(s)}
                  className="h-8 shrink-0 rounded-full border border-line-strong bg-white px-3 text-[12px] font-medium hover:bg-panel disabled:opacity-50"
                >
                  {APPROVE_LABEL[s.kind] ?? "Approve"}
                </button>
              ) : (
                <Link href={s.href || "/agents"} className="h-8 shrink-0 rounded-full border border-line-strong px-3 py-1.5 text-[12px] font-medium">
                  Review
                </Link>
              )}
            </li>
          ))}
          {open.length === 0 && <li className="rounded-2xl bg-white p-3 text-[12px] text-muted">No open recommendations from the agents.</li>}
        </ul>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {canAct && (
          <button
            type="button"
            disabled={busy}
            onClick={report}
            className="flex h-9 items-center gap-2 rounded-full bg-brand px-4 text-[12px] font-medium text-white hover:bg-brand-600 disabled:opacity-50"
          >
            <FileText size={14} /> Create operations report
          </button>
        )}
        <Link href="/agents/briefing" className="text-[12px] font-medium text-ink-2 hover:text-ink">
          Open the analyst
        </Link>
      </div>

      <form
        className="flex items-center gap-2 rounded-full bg-white py-1.5 pr-1.5 pl-4 focus-within:ring-4 focus-within:ring-brand-100"
        onSubmit={(e) => {
          e.preventDefault();
          ask();
        }}
      >
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={500}
          placeholder="Ask a follow-up, e.g. “Which lane is worst?”"
          aria-label="Ask the operations analyst"
          className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
        />
        <button
          type="submit"
          disabled={asking || question.trim().length < 3}
          aria-label="Ask"
          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-ink text-white disabled:opacity-40"
        >
          <ArrowUp size={16} />
        </button>
      </form>
    </section>
  );
}
