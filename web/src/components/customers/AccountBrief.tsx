"use client";

import clsx from "clsx";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";

import { toast } from "@/components/shell/Toaster";
import { AgentOrb } from "@/components/ui";
import type { AccountBrief as Brief } from "@/lib/api";
import { APPROVE_LABEL } from "@/lib/agents";

import { approveSuggestionAction } from "@/app/(app)/agents/actions";

const pct = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(0)}%`;

/** The Customer agent's account brief, as on the reference: the headline, the figures behind
 *  it, the busiest lane, and the agent's open drafts for this account. All from the data. */
export function AccountBrief({ brief, laneHref, canAct }: { brief: Brief; laneHref: string | null; canAct: boolean }) {
  const [pending, start] = useTransition();
  const [done, setDone] = useState<string[]>([]);
  const actions = brief.actions.filter((a) => !done.includes(a.suggestion_id));
  const chips: { text: string; tone: "neutral" | "warn" | "bad" | "ok" }[] = [
    { text: `${brief.active_shipments} active shipment${brief.active_shipments === 1 ? "" : "s"}`, tone: "neutral" },
    ...(brief.on_time_30d != null ? [{ text: `${(brief.on_time_30d * 100).toFixed(1)}% on time`, tone: brief.on_time_30d < 0.95 ? ("warn" as const) : ("ok" as const) }] : []),
    ...(brief.open_exceptions ? [{ text: `${brief.open_exceptions} open exception${brief.open_exceptions === 1 ? "" : "s"}`, tone: "bad" as const }] : []),
    ...(brief.volume_change != null ? [{ text: `${pct(brief.volume_change)} volume`, tone: brief.volume_change >= 0 ? ("ok" as const) : ("warn" as const) }] : []),
  ];

  return (
    <section className="flex flex-col gap-4 rounded-3xl bg-brand-50 p-5">
      <p className="flex items-center gap-2 text-[12px] font-medium tracking-[0.06em] text-brand uppercase">
        <AgentOrb size={20} /> Customer agent · account brief
      </p>
      <p className="text-[19px] leading-7 tracking-[-0.01em]">{brief.headline}</p>
      <div className="flex flex-wrap gap-2">
        {chips.map((c) => (
          <span
            key={c.text}
            className={clsx(
              "num rounded-full px-2.5 py-1 text-[12px] font-medium",
              c.tone === "bad" ? "bg-bad-bg text-bad" : c.tone === "warn" ? "bg-warn-bg text-warn" : c.tone === "ok" ? "bg-lime text-ink" : "bg-white text-ink",
            )}
          >
            {c.text}
          </span>
        ))}
      </div>
      {brief.top_lane && (
        <div className="flex items-center gap-3 rounded-2xl bg-white px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-medium tracking-[0.06em] text-ok uppercase">Busiest lane</p>
            <p className="truncate text-[13px]">
              {brief.top_lane} · {brief.top_lane_loads} load{brief.top_lane_loads === 1 ? "" : "s"} in the last 30 days
            </p>
          </div>
          {laneHref && (
            <Link href={laneHref} className="flex shrink-0 items-center gap-1 text-[12px] font-medium text-brand hover:underline">
              View loads <ArrowRight size={13} />
            </Link>
          )}
        </div>
      )}
      {actions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {actions.map((a, i) =>
            canAct ? (
              <button
                key={a.suggestion_id}
                type="button"
                disabled={pending}
                title={a.title}
                onClick={() =>
                  start(async () => {
                    const r = await approveSuggestionAction(a.suggestion_id);
                    toast(r.ok ? r.message : "Couldn't do that", r.ok ? undefined : r.error);
                    if (r.ok) setDone((d) => [...d, a.suggestion_id]);
                  })
                }
                className={clsx(
                  "flex h-9 max-w-[360px] items-center rounded-full px-4 text-[12px] font-medium disabled:opacity-50",
                  i === 0 ? "bg-ink text-white hover:bg-ink-2" : "border border-line-strong bg-white hover:bg-panel",
                )}
              >
                <span className="truncate">
                  {APPROVE_LABEL[a.kind] ?? "Approve"}: {a.title}
                </span>
              </button>
            ) : (
              <span key={a.suggestion_id} className="truncate text-[12px] text-ink-2">
                {a.title}
              </span>
            ),
          )}
          <Link href="/agents/customer" className="px-2 text-[12px] font-medium text-muted hover:text-ink">
            Review in the agent
          </Link>
        </div>
      )}
    </section>
  );
}
