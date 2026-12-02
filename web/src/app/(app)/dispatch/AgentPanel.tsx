import { Check, Clock, X } from "lucide-react";
import Link from "next/link";

import { Recommendation } from "@/components/dispatch/Recommendation";
import { AgentOrb } from "@/components/ui";
import { api, type AgentsPage, type Suggestion } from "@/lib/api";
import { engineLabel } from "@/lib/agents";
import { fmtTime } from "@/lib/format";
import { getTimeZone } from "@/lib/timezone";

import { RunButton } from "../agents/RunButton";

const DECISION_ICON = {
  automatic: { icon: Check, cls: "text-ok" },
  approved: { icon: Check, cls: "text-ok" },
  failed: { icon: X, cls: "text-bad" },
  dismissed: { icon: X, cls: "text-faint" },
  expired: { icon: Clock, cls: "text-faint" },
  waiting: { icon: Clock, cls: "text-faint" },
} as const;

/**
 * The Dispatch agent's open suggestions (Approve assigns the driver, Review opens the load,
 * Dismiss), then what it last resolved. `open` is loaded by the page, which also uses it for the
 * queue and Auto-assign.
 */
export async function AgentPanel({ open, canAct }: { open: Suggestion[] | null; canAct: boolean }) {
  const tz = await getTimeZone();
  const [agentsRes, resolvedRes] = await Promise.allSettled([api.agents(), api.suggestions({ status: "all", limit: 60 })]);
  const agents: AgentsPage | null = agentsRes.status === "fulfilled" ? agentsRes.value : null;
  // "Auto-handled": what the agents did or posted on their own, newest first (no approval needed).
  const auto = (resolvedRes.status === "fulfilled" ? resolvedRes.value.items : [])
    .filter((s) => s.decision === "automatic")
    .slice(0, 5);
  const decided = (resolvedRes.status === "fulfilled" ? resolvedRes.value.items : [])
    .filter((s) => ["dispatch", "route", "exception"].includes(s.agent) && ["approved", "dismissed", "failed"].includes(s.decision))
    .slice(0, 3);
  const resolved = [...auto, ...decided];
  const dispatch = agents?.agents.find((a) => a.id === "dispatch");
  const off = dispatch?.enabled === false;
  const n = open?.length ?? 0;

  return (
    <section className="flex min-h-0 flex-col gap-3 rounded-3xl bg-brand-50 p-5">
      <header className="flex items-center gap-3">
        <AgentOrb size={28} />
        <div className="min-w-0 flex-1 leading-tight">
          <h2 className="text-[15px] font-medium">Dispatch agent</h2>
          <p className="truncate text-[11px] font-medium tracking-[0.055em] text-brand uppercase">
            {off ? "Turned off" : n ? `${n} action${n === 1 ? "" : "s"} need${n === 1 ? "s" : ""} you` : "Nothing needs you"}
          </p>
        </div>
        {dispatch && (
          <span className="flex h-7 shrink-0 items-center rounded-full bg-white px-2.5 text-[12px] font-medium text-ink-2" title="How the agent writes its suggestions">
            {engineLabel(dispatch.engine, dispatch.engine === "llm" ? (agents?.model ?? "") : "")}
          </span>
        )}
      </header>

      <div className="-mr-2 flex min-h-0 flex-col gap-3 overflow-y-auto pr-2">
        {open === null ? (
          <p className="rounded-3xl bg-white p-5 text-center text-[13px] text-muted">The agent&apos;s suggestions couldn&apos;t load.</p>
        ) : n === 0 ? (
          <p className="rounded-3xl bg-white p-5 text-center text-[13px] text-muted">
            {off
              ? "The Dispatch agent is turned off in Settings."
              : "Nothing needs you. The agents propose drivers for unassigned loads, faster stop orders and rebookings for failed deliveries."}
          </p>
        ) : (
          <ol className="flex flex-col gap-3">
            {open.map((s, i) => (
              <li key={s.id}>
                <Recommendation s={s} index={i + 1} canAct={canAct} />
              </li>
            ))}
          </ol>
        )}

        {resolved.length > 0 && (
          <section className="flex flex-col gap-2 rounded-3xl bg-white p-4">
            <h3 className="eyebrow">{auto.length ? "Auto-handled · no approval needed" : "Recently resolved"}</h3>
            <ul className="flex flex-col gap-2">
              {resolved.map((s) => {
                const d = DECISION_ICON[s.decision] ?? DECISION_ICON.approved;
                const Icon = d.icon;
                return (
                  <li key={s.id} className="flex items-start gap-2 text-[12px]" title={s.decision_text || undefined}>
                    <Icon size={14} className={`mt-px shrink-0 ${d.cls}`} />
                    <span className="min-w-0 flex-1 leading-4 text-[#55565c]">
                      {s.title}
                      <span className="block text-muted">{s.decision_text || s.status}</span>
                    </span>
                    {s.resolved_at && <time className="num shrink-0 font-medium text-muted">{fmtTime(s.resolved_at, tz)}</time>}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>

      <div className="mt-auto flex items-center justify-between gap-2 pt-1">
        <Link href="/agents/dispatch" className="text-[12px] font-medium text-brand hover:underline">
          Agent settings and history
        </Link>
        {canAct && !off && <RunButton label="Run now" size="sm" />}
      </div>
    </section>
  );
}
