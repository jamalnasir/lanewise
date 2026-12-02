"use client";

import clsx from "clsx";
import { Check, Eye, Lock } from "lucide-react";
import Link from "next/link";
import { useTransition } from "react";

import { DismissButton } from "@/components/agents/DismissButton";
import { toast } from "@/components/shell/Toaster";
import { AgentOrb } from "@/components/ui";
import type { Suggestion } from "@/lib/api";
import { APPROVE_LABEL, engineLabel } from "@/lib/agents";

import { approveSuggestionAction } from "@/app/(app)/agents/actions";

/** The open AI agent suggestion about this shipment, with Approve / Review / Dismiss. */
export function ShipmentAgentCard({ s, canAct, ago }: { s: Suggestion; canAct: boolean; ago: string }) {
  const [pending, start] = useTransition();
  const approve = () =>
    start(async () => {
      const r = await approveSuggestionAction(s.id);
      toast(r.ok ? r.message : "Couldn't do that", r.ok ? undefined : r.error);
    });
  return (
    <article
      aria-label={`${s.agent_label} suggestion`}
      className={clsx("overflow-hidden rounded-[20px] border border-brand-100 bg-white", pending && "opacity-60")}
    >
      <div className="p-4">
        <header className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-1.5 rounded-full bg-brand-50 py-0.5 pr-2.5 pl-0.5 text-[12px] font-medium text-brand-600">
            <AgentOrb size={18} />
            {s.agent_label}
          </span>
          <span className="truncate text-[12px] text-muted" title={engineLabel(s.engine, s.model)}>
            {engineLabel(s.engine, s.model)} · {ago}
          </span>
        </header>
        <h3 className="mt-3 text-[15px] font-medium tracking-[-0.2px]">{s.title}</h3>
        {s.body && <p className="mt-2 text-[13px] leading-5 text-ink-2">{s.body}</p>}
        {s.impact && (
          <p className="mt-3 rounded-xl bg-panel px-3 py-2 text-[12px]">
            <span className="text-muted">Impact </span>
            <span className="font-medium">{s.impact}</span>
          </p>
        )}
      </div>
      <div className="flex flex-col gap-2.5 bg-brand-50 px-4 py-3">
        {s.waiting_for || canAct ? (
          <p className="flex items-center gap-2 text-[12px] text-ink-2">
            <Lock size={13} className="text-warn" />
            {s.waiting_for ? `Waiting for ${s.waiting_for}` : "Needs your approval"}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5">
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
          <Link
            href={s.href || `/agents/${s.agent}`}
            className="flex h-8 items-center gap-1.5 rounded-full border border-line-strong bg-white px-3 text-[12px] font-medium hover:bg-panel"
          >
            <Eye size={14} /> Review
          </Link>
          {canAct && <DismissButton id={s.id} className="!h-8 font-medium" />}
        </div>
      </div>
    </article>
  );
}
