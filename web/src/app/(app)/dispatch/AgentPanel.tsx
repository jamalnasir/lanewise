import Link from "next/link";

import { SuggestionCard } from "@/components/agents/SuggestionCard";
import { AgentOrb } from "@/components/ui";
import { api, getMe, type AgentsPage, type SuggestionsPage } from "@/lib/api";
import { engineLabel } from "@/lib/agents";
import { canOperate } from "@/lib/roles";

import { RunButton } from "../agents/RunButton";

/** The Dispatch agent's open suggestions, with Approve (assigns the driver) and Dismiss. */
export async function AgentPanel() {
  let list: SuggestionsPage;
  let agents: AgentsPage;
  try {
    [list, agents] = await Promise.all([api.suggestions({ agent: "dispatch", status: "open", limit: 6 }), api.agents()]);
  } catch {
    return null;
  }
  const me = await getMe();
  const dispatch = agents.agents.find((a) => a.id === "dispatch");
  const canAct = canOperate(me.role);

  return (
    <section className="ai-surface flex flex-col rounded-3xl p-5">
      <div className="flex items-center gap-3 px-1">
        <AgentOrb size={36} />
        <div className="flex-1 leading-tight">
          <p className="text-[16px] font-medium">Dispatch agent</p>
          <p className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-brand">
            {dispatch?.enabled === false ? "Off" : engineLabel(dispatch?.engine ?? "rules", dispatch?.engine === "llm" ? agents.model : "")} · {list.items.length} open
          </p>
        </div>
        {canAct && <RunButton agent="dispatch" label="Run" size="sm" />}
      </div>

      <div className="mt-4 space-y-3">
        {list.items.map((s) => (
          <SuggestionCard key={s.id} s={s} canAct={canAct} compact showAgent={false} />
        ))}
        {list.items.length === 0 && (
          <p className="rounded-2xl bg-white p-5 text-center text-[13px] text-muted">
            {dispatch?.enabled === false ? "The Dispatch agent is turned off in Settings." : "Every load picking up in the next 24 hours has a driver."}
          </p>
        )}
      </div>
      <Link href="/agents" className="mt-3 px-1 text-[12.5px] font-medium text-brand hover:underline">
        All agents and history
      </Link>
    </section>
  );
}
