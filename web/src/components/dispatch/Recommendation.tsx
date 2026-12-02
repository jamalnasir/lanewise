"use client";

import clsx from "clsx";
import Link from "next/link";
import { useTransition } from "react";

import { DismissButton } from "@/components/agents/DismissButton";
import { toast } from "@/components/shell/Toaster";
import type { Suggestion } from "@/lib/api";
import { APPROVE_LABEL } from "@/lib/agents";

import { approveSuggestionAction } from "@/app/(app)/agents/actions";

/** One open Dispatch-agent suggestion, numbered, with Approve / Review / Dismiss. */
export function Recommendation({ s, index, canAct }: { s: Suggestion; index: number; canAct: boolean }) {
  const [pending, start] = useTransition();
  const approve = () =>
    start(async () => {
      const r = await approveSuggestionAction(s.id);
      toast(r.ok ? r.message : "Couldn't do that", r.ok ? undefined : r.error);
    });

  return (
    <article className={clsx("flex flex-col gap-3 rounded-3xl bg-white p-4", pending && "opacity-60")} aria-label={`Recommendation ${index}`}>
      <div className="flex items-start gap-2">
        <span className="num flex h-6 shrink-0 items-center rounded-full bg-brand px-2 text-[12px] font-medium text-white">{String(index).padStart(2, "0")}</span>
        <div className="mt-[3px] min-w-0">
          <h3 className="text-[13px] leading-[18px] font-semibold">{s.title}</h3>
          {s.agent_label && <p className="text-[11px] font-medium tracking-[0.04em] text-brand uppercase">{s.agent_label}</p>}
        </div>
      </div>
      {s.body && <p className="line-clamp-3 text-[12px] leading-4 whitespace-pre-line text-[#55565c]">{s.body}</p>}
      {s.impact && (
        <span className="flex h-6 w-fit items-center rounded-lg bg-ok-bg px-2 text-[12px] font-medium text-ok">{s.impact}</span>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {canAct && (
          <button
            type="button"
            disabled={pending}
            onClick={approve}
            className="flex h-[30px] items-center rounded-full bg-ink px-3 text-[12px] font-medium text-white hover:bg-ink-2 disabled:opacity-50"
          >
            {APPROVE_LABEL[s.kind] ?? "Approve"}
          </button>
        )}
        <Link
          href={s.href || "/agents"}
          className="flex h-[30px] items-center rounded-full border border-line-strong bg-white px-3 text-[12px] font-medium hover:bg-panel"
        >
          Review
        </Link>
        {canAct && <DismissButton id={s.id} className="font-medium text-ink-2" />}
      </div>
    </article>
  );
}
