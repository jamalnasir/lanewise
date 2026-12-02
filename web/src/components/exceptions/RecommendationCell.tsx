"use client";

import clsx from "clsx";
import Link from "next/link";
import { useTransition } from "react";

import { DismissButton } from "@/components/agents/DismissButton";
import { toast } from "@/components/shell/Toaster";
import { AgentOrb } from "@/components/ui";
import { APPROVE_LABEL } from "@/lib/agents";

import { approveSuggestionAction } from "@/app/(app)/agents/actions";

export type Rec = {
  id: string;
  agent: string;
  agent_label: string;
  title: string;
  decision: string;
  actionable: boolean;
  kind?: string;
};

/** The agent's newest suggestion about this exception: agent chip, what it proposes, and —
 *  while it waits for a person — Approve / Dismiss right in the row. */
export function RecommendationCell({ rec, canAct }: { rec: Rec; canAct: boolean }) {
  const [pending, start] = useTransition();
  const waiting = rec.decision === "waiting" && rec.actionable;
  const approve = () =>
    start(async () => {
      const r = await approveSuggestionAction(rec.id);
      toast(r.ok ? r.message : "Couldn't do that", r.ok ? undefined : r.error);
    });

  return (
    <div className={clsx("min-w-0", pending && "opacity-60")}>
      {/* Agent chip and, while it waits, the decision on the same line, so rows stay two lines. */}
      <div className="mb-1 flex min-w-0 items-center gap-3 text-[12px]">
        <Link
          href={`/agents/${rec.agent}`}
          className="inline-flex h-5 min-w-0 items-center gap-1.5 rounded-md bg-brand-50 pr-2 pl-1 text-[11px] font-medium text-brand hover:bg-brand-100"
        >
          <AgentOrb size={12} />
          <span className="truncate">{rec.agent_label}</span>
        </Link>
        {waiting && canAct && (
          <>
            <button type="button" disabled={pending} onClick={approve} className="shrink-0 font-medium text-brand hover:underline disabled:opacity-50">
              {(rec.kind && APPROVE_LABEL[rec.kind]) || "Approve"}
            </button>
            <DismissButton id={rec.id} className="shrink-0 font-medium text-muted hover:text-ink" />
          </>
        )}
      </div>
      <p className="truncate text-[12px] font-medium text-ink" title={rec.title}>
        {rec.title}
      </p>
    </div>
  );
}
