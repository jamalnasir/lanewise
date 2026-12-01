"use client";

import clsx from "clsx";
import { Check } from "lucide-react";
import Link from "next/link";
import { useTransition } from "react";

import { DismissButton } from "@/components/agents/DismissButton";
import { toast } from "@/components/shell/Toaster";
import { AgentOrb } from "@/components/ui";
import type { Suggestion } from "@/lib/api";
import { APPROVE_LABEL } from "@/lib/agents";

import { approveSuggestionAction } from "@/app/(app)/agents/actions";

/** The open agent suggestion for the selected load, with inline Approve / Review / Dismiss. */
export function AgentCard({ s, canAct }: { s: Suggestion; canAct: boolean }) {
  const [pending, start] = useTransition();
  const approve = () =>
    start(async () => {
      const r = await approveSuggestionAction(s.id);
      toast(r.ok ? r.message : "Couldn't do that", r.ok ? undefined : r.error);
    });
  return (
    <article className={clsx("flex flex-col items-start gap-3 rounded-3xl bg-brand-50 p-4", pending && "opacity-60")} aria-label={`${s.agent_label} suggestion`}>
      <p className="eyebrow flex min-w-0 items-center gap-2 !tracking-[0.6px] !text-brand-600">
        <AgentOrb size={20} />
        <span className="truncate">
          {s.agent_label}
          {s.impact ? ` · ${s.impact}` : ""}
        </span>
      </p>
      <h3 className="text-[13px] leading-[18px] font-semibold">{s.title}</h3>
      {s.body && <p className="line-clamp-3 text-[12px] leading-4 text-[#55565c]">{s.body}</p>}
      <div className="flex flex-wrap items-center gap-1">
        {canAct && (
          <button
            type="button"
            disabled={pending}
            onClick={approve}
            className="flex h-8 items-center gap-1.5 rounded-full bg-ink px-3 text-[12px] font-medium text-white hover:bg-ink-2 disabled:opacity-50"
          >
            <Check size={14} />
            {APPROVE_LABEL[s.kind] ?? "Approve"}
          </button>
        )}
        <Link href={s.href || `/agents/${s.agent}`} className="flex h-8 items-center rounded-full px-3 text-[12px] font-medium text-[#55565c] hover:text-ink">
          Review
        </Link>
        {canAct && <DismissButton id={s.id} className="!h-8 font-medium" />}
      </div>
    </article>
  );
}
